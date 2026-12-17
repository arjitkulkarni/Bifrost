#!/usr/bin/env node
/**
 * Runs the checks that a repository declares in bifrost.config.json and writes what happened to a
 * results file, from which Bifröst makes evidence.
 *
 *   node bifrost-runner.mjs <request.json> <results.json>
 *
 * The working directory is a checkout of the commit to check. The same program runs in GitHub
 * Actions and on a developer's machine, so both report the same things in the same way.
 *
 * What it takes care of: commands start without a shell and see only a short list of environment
 * variables, nothing they start outlives them, output is cut and cleaned of secrets, and a check
 * that did not run is never reported as passed.
 *
 * What it is not: a sandbox. The commands are code of the repository and run with all the rights of
 * whoever starts this program. Isolation has to come from the machine around it.
 *
 * It is one file without dependencies because repositories keep a copy of it.
 *
 * Exit code 0: the results are complete, whatever the checks said. Exit code 1: the request is not
 * usable, the results could not be written, or the run was stopped before its end.
 */
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  accessSync,
  constants,
  fstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';

const WINDOWS = process.platform === 'win32';
const SELF = fileURLToPath(import.meta.url);

const LIMITS = {
  requestBytes: 1024 * 1024,
  checks: 50,
  testFiles: 5000,
  commandLength: 4000,
  /** Output that is read per command. */
  outputBytes: 8 * 1024 * 1024,
  /** A command that writes more than this is stopped before it fills the disk. */
  outputOnDisk: 512 * 1024 * 1024,
  lineLength: 4000,
  failures: 50,
  nameLength: 500,
  messageLength: 2000,
  summaryLength: 500,
  logLength: 8000,
  defaultSeconds: 600,
  defaultMinutes: 60,
};

const KINDS = {
  typecheck: { category: 'typecheck', name: 'type check' },
  unit_tests: { category: 'tests', name: 'tests', countsTests: true },
  integration_tests: { category: 'integration', name: 'integration tests', countsTests: true },
  build: { category: 'build', name: 'build' },
  migration_up_down: { category: 'database_migration', name: 'migration' },
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const plural = (count, noun) => `${count} ${noun}${count === 1 ? '' : 's'}`;
const isText = (value, max) => typeof value === 'string' && value.length > 0 && value.length <= max;

// ── Request ────────────────────────────────────────────────────────────

/** Checks the request by hand, because this file has no dependencies. Throws what is wrong with it. */
export function parseRequest(text) {
  const refuse = (reason) => {
    throw new Error(`The request cannot be used: ${reason}.`);
  };
  let request;
  try {
    request = JSON.parse(text);
  } catch {
    refuse('it is not valid JSON');
  }
  if (typeof request !== 'object' || request === null) refuse('it is not an object');
  if (request.protocolVersion !== 1) {
    refuse('this program knows version 1 of the protocol. Copy the current one from Bifröst');
  }
  const { runId, repoKey, headSha, checks } = request;
  if (!isText(runId, 200)) refuse('runId is missing');
  if (!isText(repoKey, 300)) refuse('repoKey is missing');
  if (typeof headSha !== 'string' || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(headSha)) {
    refuse('headSha is not a full commit id');
  }
  if (!Array.isArray(checks) || checks.length > LIMITS.checks) {
    refuse(`checks is not a list of at most ${LIMITS.checks}`);
  }
  const ids = new Set();
  for (const check of checks) {
    if (typeof check !== 'object' || check === null || !isText(check.checkId, 400)) {
      refuse('a check has no checkId');
    }
    if (ids.has(check.checkId)) refuse('two checks have the same checkId');
    ids.add(check.checkId);
    if (!Object.hasOwn(KINDS, check.kind)) refuse(`${check.checkId} has an unknown kind`);
    for (const key of ['command', 'downCommand']) {
      if (check[key] !== undefined && typeof check[key] !== 'string') {
        refuse(`${key} of ${check.checkId} is not a text`);
      }
    }
    const { testFiles = [], timeoutSeconds } = check;
    if (!Array.isArray(testFiles) || testFiles.length > LIMITS.testFiles) {
      refuse(`testFiles of ${check.checkId} is not a list of at most ${LIMITS.testFiles}`);
    }
    if (testFiles.some((file) => !isText(file, 4096))) {
      refuse(`testFiles of ${check.checkId} contains something that is not a path`);
    }
    if (timeoutSeconds !== undefined && !(Number.isInteger(timeoutSeconds) && timeoutSeconds > 0)) {
      refuse(`timeoutSeconds of ${check.checkId} is not a positive whole number`);
    }
  }
  return { runId, repoKey, headSha, checks };
}

// ── Commands ───────────────────────────────────────────────────────────

const USE_A_SCRIPT = 'Put it into a script in package.json and declare "npm run <script>"';

/**
 * Splits a command into arguments. Commands come from a file that every pull request can change, so
 * no shell ever sees them. Whatever only a shell could do is refused instead of passed on as text:
 * `a && b` would otherwise run `a`, ignore `b` and look like a success.
 */
export function splitCommand(command) {
  if (command.length > LIMITS.commandLength) {
    throw new Error(`The command is longer than ${LIMITS.commandLength} characters.`);
  }
  const needsShell = (what) =>
    new Error(`Commands run without a shell, so ${what}. ${USE_A_SCRIPT}.`);
  const args = [];
  let current = null;
  let quote = null;
  for (let i = 0; i < command.length; i++) {
    const char = command[i];
    const next = command[i + 1] ?? '';
    if (char === '\0') throw new Error('The command contains a character that is not allowed.');
    if (quote === "'") {
      if (char === "'") quote = null;
      else current += char;
      continue;
    }
    if (char === '`' || (char === '$' && /[A-Za-z_({]/.test(next))) {
      throw needsShell(`"${char === '$' ? `$${next}` : char}" would not be replaced`);
    }
    if (quote === '"') {
      if (char === '"') quote = null;
      else if (char === '\\' && (next === '"' || next === '\\')) current += command[++i];
      else current += char;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      current ??= '';
    } else if (/[&|;<>\n\r]/.test(char)) {
      throw needsShell(
        /[\n\r]/.test(char) ? 'it has to be a single line' : `"${char}" has no meaning here`,
      );
    } else if (/\s/.test(char)) {
      if (current !== null) args.push(current);
      current = null;
    } else if (char === '\\' && /[\s"']/.test(next)) {
      throw new Error('A backslash in front of a space or a quote is not supported. Use quotes.');
    } else {
      current = (current ?? '') + char;
    }
  }
  if (quote) throw new Error(`A ${quote} in the command is never closed.`);
  if (current !== null) args.push(current);
  if (!args.length || !args[0]) throw new Error('The command is empty.');
  if (/^[A-Za-z_]\w*=/.test(args[0])) {
    throw needsShell(`a variable cannot be set in front of the command`);
  }
  return args;
}

const isFile = (file) => {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
};
const isExecutable = (file) => {
  try {
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};
const pathOf = (env) => {
  const key = Object.keys(env).find((name) => name.toUpperCase() === 'PATH');
  return (key ? env[key] : '').split(path.delimiter).filter((dir) => path.isAbsolute(dir));
};

/**
 * Finds the program of a command. Returns what to start, or throws why it cannot be started.
 * Searching here instead of leaving it to the system gives a clear message for a missing program,
 * and keeps Windows from starting a program of the same name that lies in the checkout.
 */
export function resolveProgram([name, ...args], { cwd, env }) {
  const hasFolder = /[\\/]/.test(name);
  const places = hasFolder
    ? [path.resolve(cwd, name)]
    : pathOf(env).map((dir) => path.join(dir, name));
  if (!WINDOWS) {
    const found = places.filter(isFile);
    const file = found.find(isExecutable);
    if (file) return { file, args };
    if (found.length) throw new Error(`"${name}" is not executable. Set its mode with chmod +x.`);
  } else {
    const endings = /\.(?:exe|com|cmd|bat)$/i.test(name) ? [''] : ['.com', '.exe', '.cmd', '.bat'];
    for (const place of places) {
      const file = endings.map((ending) => place + ending).find(isFile);
      if (!file) continue;
      if (!/\.(?:cmd|bat)$/i.test(file)) return { file, args };
      const script = scriptBehind(file);
      if (script) return { file: process.execPath, args: [script, ...args] };
      throw new Error(`"${name}" is a batch file, which only a shell can run. ${USE_A_SCRIPT}.`);
    }
    if (hasFolder && isFile(places[0])) {
      throw new Error(
        `Windows cannot start "${name}". Name its program first, as in "node ${name}".`,
      );
    }
  }
  if (hasFolder) throw new Error(`The program "${name}" does not exist in the repository.`);
  throw new Error(
    `The program "${name}" was not found. A tool from node_modules is started with "npx ${name}" or through a script in package.json.`,
  );
}

/**
 * On Windows npm, npx and the tools in node_modules/.bin are batch files, and those need cmd.exe,
 * which reads `&` and `%` in arguments as commands. Each of them only starts a JavaScript file, so
 * that file is started directly.
 */
function scriptBehind(batchFile) {
  const dir = path.dirname(batchFile);
  const name = path.basename(batchFile).toLowerCase();
  if (name === 'npm.cmd' || name === 'npx.cmd') {
    const script = path.join(dir, 'node_modules/npm/bin', `${name.slice(0, 3)}-cli.js`);
    if (isFile(script)) return script;
  }
  const text = readFileSync(batchFile, 'utf8').slice(0, 20_000);
  // The shape that npm writes keeps the interpreter in a variable, and that can be another one.
  if (text.includes('%_prog%') && !text.includes('SET "_prog=node"')) return null;
  const call =
    /(?:"%_prog%"|"%(?:~dp0|dp0%)\\node\.exe"|\bnode)\s+"%(?:~dp0|dp0%)([^"%\r\n]+)"\s+%\*/.exec(
      text,
    );
  const script = call && path.join(dir, call[1]);
  return script && isFile(script) ? script : null;
}

// ── Environment ────────────────────────────────────────────────────────

/** Reads a setting of this program. All of them are described in runner/README.md. */
const setting = (name) => (process.env[name] ?? '').trim();

const PASSED_ON = new Set(
  (WINDOWS
    ? 'PATH PATHEXT SYSTEMROOT SYSTEMDRIVE WINDIR COMSPEC TEMP TMP USERPROFILE HOMEDRIVE HOMEPATH HOME USERNAME APPDATA LOCALAPPDATA PROGRAMDATA PROGRAMFILES PROGRAMFILES(X86) NUMBER_OF_PROCESSORS PROCESSOR_ARCHITECTURE OS LANG TZ'
    : 'PATH HOME USER LOGNAME SHELL TMPDIR LANG LANGUAGE LC_ALL LC_CTYPE TZ'
  ).split(' '),
);

/**
 * The environment of the commands. It is a list of what they may see, not of what to hide, because
 * nobody knows the names of all secrets that a machine has in its environment.
 */
export function childEnvironment(source, extraNames = []) {
  const extra = new Set(extraNames);
  const env = {};
  for (const [name, value] of Object.entries(source)) {
    // Windows ignores the case of these names and usually writes "Path".
    if (PASSED_ON.has(WINDOWS ? name.toUpperCase() : name) || extra.has(name)) env[name] = value;
  }
  const pathKey = Object.keys(env).find((name) => name.toUpperCase() === 'PATH') ?? 'PATH';
  // The commands use the same Node.js as this program, and the npm that belongs to it.
  env[pathKey] = [path.dirname(process.execPath), env[pathKey]]
    .filter(Boolean)
    .join(path.delimiter);
  return Object.assign(env, {
    CI: 'true',
    NO_COLOR: '1',
    npm_config_audit: 'false',
    npm_config_fund: 'false',
    npm_config_update_notifier: 'false',
  });
}

// ── Processes ──────────────────────────────────────────────────────────

/**
 * Between this program and a command stands a small process, which is this file once more. It waits
 * until it can be stopped together with everything below it and only then starts the command, so
 * there is no moment in which something could slip away. If this program dies, it ends the command.
 */
const GATE = '--gate';

function waitAtGate() {
  process.once('disconnect', () =>
    WINDOWS ? process.kill(process.pid, 'SIGKILL') : stopGroup(process.pid, process.env[MARK]),
  );
  process.once('message', ({ file, args, options }) => {
    // Output and errors go into the same file, so they keep the order in which they were written.
    const child = spawn(file, args, { ...options, stdio: ['ignore', 1, 1], windowsHide: true });
    child.once('error', (error) => process.send({ error: error.code || error.message }));
    child.once('exit', (code, signal) => process.send({ code, signal }));
  });
}

/**
 * Windows knows no process groups, and following parent ids loses every process whose parent has
 * ended, which is what npm leaves behind. A job object holds everything that is started inside it,
 * and closing its last handle ends all of it, even when this program is killed. Node.js cannot
 * create one, so a PowerShell process does.
 */
const JOB_KEEPER = `
$ProgressPreference = 'SilentlyContinue'
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Threading;
public static class JobKeeper {
  [StructLayout(LayoutKind.Sequential)]
  struct Limits {
    public long ProcessTime, JobTime; public uint Flags; public UIntPtr MinSet, MaxSet;
    public uint Active; public UIntPtr Affinity; public uint Priority, Scheduling;
    public ulong Io1, Io2, Io3, Io4, Io5, Io6; public UIntPtr Memory1, Memory2, Memory3, Memory4;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct Usage { public long Time1, Time2, Time3, Time4; public uint Faults, Total, Active, Ended; }
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
  static extern IntPtr CreateJobObject(IntPtr security, string name);
  [DllImport("kernel32.dll")]
  static extern bool SetInformationJobObject(IntPtr job, int kind, ref Limits limits, int size);
  [DllImport("kernel32.dll")]
  static extern bool QueryInformationJobObject(IntPtr job, int kind, ref Usage usage, int size, IntPtr used);
  [DllImport("kernel32.dll")] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32.dll")] static extern bool TerminateJobObject(IntPtr job, uint exitCode);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, int id);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);

  static IntPtr Hold(int id) {
    var job = CreateJobObject(IntPtr.Zero, null);
    var limits = new Limits { Flags = 0x2000 }; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    var process = OpenProcess(0x0101, false, id); // PROCESS_SET_QUOTA | PROCESS_TERMINATE
    var held = SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf(limits))
      && AssignProcessToJobObject(job, process);
    CloseHandle(process);
    if (held) return job;
    CloseHandle(job);
    return IntPtr.Zero;
  }
  static bool IsEmpty(IntPtr job) {
    var usage = new Usage();
    return QueryInformationJobObject(job, 1, ref usage, Marshal.SizeOf(usage), IntPtr.Zero)
      && usage.Active == 0;
  }
  public static void Serve() {
    var job = IntPtr.Zero;
    Console.WriteLine("ready");
    for (string line; (line = Console.ReadLine()) != null; ) {
      if (line != "stop") {
        job = Hold(int.Parse(line));
        Console.WriteLine(job == IntPtr.Zero ? "refused" : "held");
        continue;
      }
      TerminateJobObject(job, 1);
      for (var i = 0; i < 500 && !IsEmpty(job); i++) Thread.Sleep(10);
      Console.WriteLine(IsEmpty(job) ? "stopped" : "alive");
      CloseHandle(job);
    }
  }
}
'@
[JobKeeper]::Serve()`;

const systemProgram = (name) => path.join(setting('SystemRoot') || 'C:\\Windows', 'System32', name);

const INCOMPLETE_STOP =
  'Windows did not allow a job object here, so a process that detached itself from the command may still be running.';

/** Holds processes together so that they can be stopped together. One per run. */
async function startTreeKeeper() {
  if (!WINDOWS) {
    return { hold: async () => true, stop: (gate, mark) => stopGroup(gate.pid, mark), close() {} };
  }
  const powershell = spawn(
    systemProgram('WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', JOB_KEEPER],
    { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true },
  );
  const answers = [];
  const waiting = [];
  let alive = true;
  const deliver = (answer) => (waiting.length ? waiting.shift()(answer) : answers.push(answer));
  const end = () => {
    alive = false;
    while (waiting.length) waiting.shift()('gone');
  };
  powershell.once('error', end);
  powershell.once('exit', end);
  powershell.stdin.on('error', end);
  createInterface({ input: powershell.stdout }).on('line', deliver);
  const answer = (timeoutMs) => {
    if (answers.length) return answers.shift();
    if (!alive) return 'gone';
    const given = new Promise((resolve) => waiting.push(resolve));
    return Promise.race([given, sleep(timeoutMs).then(() => 'late')]);
  };
  const ask = (text) => {
    if (alive) powershell.stdin.write(`${text}\n`);
    return answer(10_000);
  };
  // Compiling the helper takes under a second, but much longer on a busy machine.
  let usable = (await answer(60_000)) === 'ready';
  return {
    async hold(gate) {
      if (usable && (await ask(gate.pid)) === 'held') return true;
      usable = false;
      return false;
    },
    async stop(gate) {
      if (usable && (await ask('stop')) === 'stopped') return;
      const args = ['/PID', String(gate.pid), '/T', '/F'];
      await new Promise((resolve) =>
        execFile(systemProgram('taskkill.exe'), args, { windowsHide: true }, resolve),
      );
      gate.kill('SIGKILL');
    },
    close() {
      powershell.stdin.end();
      powershell.kill();
    },
  };
}

/** Linux and macOS: ends the process group and whatever left it but still carries the mark. */
async function stopGroup(groupId, mark) {
  const kill = (id) => {
    try {
      process.kill(id, 'SIGKILL');
      return true;
    } catch {
      return false;
    }
  };
  // Repeated, because a process can start another one while the list is being read. The group comes
  // last: when the gate does this, it is a member and ends with it.
  for (let round = 0; round < 20; round++) {
    const hit = [...markedProcesses(mark), -groupId].map(kill);
    if (!hit.includes(true)) return;
    await sleep(25);
  }
}

/** A variable that all processes of a command inherit and by which they are found again. */
const MARK = 'BIFROST_MARK';

/** Only Linux shows the environment of a process. Elsewhere the process group has to be enough. */
function markedProcesses(mark) {
  let entries;
  try {
    entries = readdirSync('/proc');
  } catch {
    return [];
  }
  const carriesMark = (id) => {
    try {
      return readFileSync(`/proc/${id}/environ`, 'latin1').includes(`${MARK}=${mark}`);
    } catch {
      return false; // Ended in the meantime, or belongs to somebody else.
    }
  };
  return entries
    .filter((entry) => /^\d+$/.test(entry) && Number(entry) !== process.pid && carriesMark(entry))
    .map(Number);
}

/**
 * Runs one program to its end, its timeout or the end of the whole run, whichever comes first.
 * Afterwards nothing that it started is running any more, also when it ended by itself.
 *
 * Its output goes into a file. With a pipe, programs on Windows lose their last lines when they
 * exit, scripts that write to /dev/stdout fail, and whoever keeps it open can make us wait.
 */
async function execute({ file, args }, timeoutMs, { cwd, env, trees, stopped, workFile }) {
  const outputFile = `${workFile}.${randomBytes(6).toString('hex')}.log`;
  const output = await open(outputFile, 'ax+');
  const mark = randomBytes(12).toString('hex');
  const marked = { ...env, [MARK]: mark };
  const timers = [];
  let note = '';
  try {
    const gate = spawn(process.execPath, [SELF, GATE], {
      cwd,
      env: marked,
      detached: !WINDOWS,
      windowsHide: true,
      stdio: ['ignore', output.fd, output.fd, 'ipc'],
    });
    const ended = new Promise((resolve) => {
      gate.once('message', resolve);
      gate.once('error', (error) => resolve({ error: error.code }));
      gate.once('disconnect', () => resolve({ signal: 'SIGKILL' }));
      timers.push(setTimeout(() => resolve({ timedOut: true }), timeoutMs));
      const tooMuch = () => fstatSync(output.fd).size > LIMITS.outputOnDisk;
      timers.push(setInterval(() => tooMuch() && resolve({ flooded: true }), 500));
      stopped.then(() => resolve({ halted: true }));
    });
    let result;
    try {
      if (gate.pid !== undefined && !(await trees.hold(gate))) note = INCOMPLETE_STOP;
      // A closed channel is reported as an event, so an error of `send` has nothing to add.
      if (gate.connected) gate.send({ file, args, options: { cwd, env: marked } }, () => {});
      result = await ended;
    } finally {
      if (gate.pid !== undefined) await trees.stop(gate, mark);
    }
    return {
      exitCode: result.code ?? null,
      signal: result.signal ?? null,
      error: result.error ?? null,
      stopReason: ['timedOut', 'flooded', 'halted'].find((reason) => result[reason]) ?? null,
      ...(await readEnd(output)),
      note,
    };
  } finally {
    timers.forEach(clearTimeout);
    await output.close();
    await rm(outputFile, { force: true, maxRetries: 20, retryDelay: 100 });
  }
}

/** The end of the output, because summaries and errors are there. */
async function readEnd(output) {
  const { size } = await output.stat();
  const start = Math.max(0, size - LIMITS.outputBytes);
  const buffer = Buffer.alloc(size - start);
  const { bytesRead } = await output.read(buffer, 0, buffer.length, start);
  const text = buffer.toString('utf8', 0, bytesRead);
  return { output: start > 0 ? text.slice(text.indexOf('\n') + 1) : text, cut: start > 0 };
}

// ── Cleaning of output ─────────────────────────────────────────────────

const REDACTED = '[REDACTED]';
const SECRET_WORD =
  '(?:secret|token|password|passwd|pwd|api[_-]?key|private[_-]?key|credential|client[_-]?secret)';
/** Every repetition has an upper bound, so that hostile output cannot make a pattern slow. */
const SECRET_PATTERNS = [
  [
    /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]{0,40}PRIVATE KEY-----|$)/g,
    REDACTED,
  ],
  [/\b([a-z][a-z0-9+.-]{0,30}:\/\/)[^\s/:@]{0,200}:[^\s/@]{1,400}@/gi, `$1${REDACTED}@`],
  [/\b(Bearer)\s{1,5}[A-Za-z0-9\-._~+/]{8,4000}={0,2}/gi, `$1 ${REDACTED}`],
  [/\b(Basic)\s{1,5}[A-Za-z0-9+/]{16,4000}={0,2}/g, `$1 ${REDACTED}`],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{16,255}|github_pat_[A-Za-z0-9_]{16,255})/g, REDACTED],
  [/\b(?:xai|sk|npm|glpat|xox[abprs])[-_][A-Za-z0-9_-]{16,255}/g, REDACTED],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, REDACTED],
  [/\beyJ[A-Za-z0-9_-]{5,4000}\.[A-Za-z0-9_-]{5,4000}\.[A-Za-z0-9_-]{5,4000}/g, REDACTED],
  [
    new RegExp(
      `([A-Za-z0-9_.-]{0,60}${SECRET_WORD}[A-Za-z0-9_.-]{0,60}["']?\\s{0,5}[=:]\\s{0,5}["']?)(?!\\[REDACTED)[^\\s"'&,;)}\\]]{1,4000}`,
      'gi',
    ),
    `$1${REDACTED}`,
  ],
];

/** Removes what is only meant for a terminal, and everything that could hide or disguise text. */
export function plainText(text) {
  return text
    .replace(
      /\u001b(?:\[[0-?]{0,40}[ -/]{0,10}[@-~]|\][^\u0007\u001b]{0,4000}(?:\u0007|\u001b\\)?|[@-Z\\-_])/g,
      '',
    )
    .replace(/\r+\n/g, '\n')
    .split('\n')
    .map((line) => line.slice(line.lastIndexOf('\r') + 1).trimEnd())
    .join('\n')
    .replace(
      /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g,
      '',
    );
}

/** Cleans texts of one run: `paths` shortens file names, `secrets` blanks what looks like one. */
export function createCleaner({ cwd, env }) {
  const homes = [env.USERPROFILE, env.HOME, os.homedir(), accountHome()];
  const places = new Map();
  for (const [dirs, inside, itself] of [
    [homes, '~/', '~'],
    [[cwd, realPath(cwd)], '', '.'],
  ]) {
    for (const dir of dirs.filter((name) => name && path.isAbsolute(name))) {
      for (const [text, separator] of spellings(dir))
        places.set(text, { separator, inside, itself });
    }
  }
  // The checkout usually lies in the home folder, so the longer name has to be looked for first.
  const ordered = [...places].sort(([a], [b]) => b.length - a.length);
  const values = Object.entries(env)
    .filter(([name, value]) => new RegExp(SECRET_WORD, 'i').test(name) && value.length >= 6)
    .map(([, value]) => value);
  return {
    paths: (text) => ordered.reduce((out, [name, place]) => shortenPath(out, name, place), text),
    secrets(text) {
      const known = values.reduce((out, value) => out.split(value).join(REDACTED), text);
      return SECRET_PATTERNS.reduce((out, [pattern, to]) => out.replace(pattern, to), known);
    },
  };
}

/** Looks only at the given text and never at the new one, which would be slow for long outputs. */
function shortenPath(text, name, { separator, inside, itself }) {
  let out = '';
  let done = 0;
  for (let at = text.indexOf(name); at >= 0; at = text.indexOf(name, done)) {
    const end = at + name.length;
    // "/srv/root" and "/root-2" are other folders than "/root": the name is only a part of theirs.
    const partOfAnother =
      /[\w.-]/.test(text.charAt(at - 1)) || /^(?:[\w-]|\.\w)/.test(text.slice(end, end + 2));
    const goesOn = !partOfAnother && text.startsWith(separator, end);
    out += text.slice(done, at) + (partOfAnother ? name : goesOn ? inside : itself);
    done = goesOn ? end + separator.length : end;
  }
  return out + text.slice(done);
}

const realPath = (dir) => {
  try {
    return realpathSync.native(dir);
  } catch {
    return dir;
  }
};

/** The home folder of the account, also when the environment names another one. */
const accountHome = () => {
  try {
    return os.userInfo().homedir;
  } catch {
    return '';
  }
};

/** The ways in which tools print a folder, each with its separator: native, with slashes, as a URL and inside JSON. */
function spellings(dir) {
  const bare = dir.replace(/[\\/]+$/, '');
  if (bare.length < 4) return [];
  const drives = /^[A-Za-z]:/.test(bare)
    ? [bare[0].toUpperCase() + bare.slice(1), bare[0].toLowerCase() + bare.slice(1)]
    : [bare];
  return drives.flatMap((text) => [
    [pathToFileURL(text).href, '/'],
    [text.replaceAll('\\', '\\\\'), path.sep === '/' ? '/' : '\\\\'],
    [text, path.sep],
    [text.replaceAll('\\', '/'), '/'],
  ]);
}

const shorten = (text, max) => (text.length <= max ? text : `${text.slice(0, max - 1)}…`);

/** The part of the output that is kept. What was left out is said in its place. */
export function excerptOf(text, clean, keep = 'end') {
  const trimmed = text.trim();
  // Cleaned with a margin first: a secret that is cut in half would not be recognised any more.
  const margin = LIMITS.logLength * 3;
  const part = keep === 'end' ? trimmed.slice(-margin) : trimmed.slice(0, margin);
  const cleaned = clean.secrets(part);
  if (part.length === trimmed.length && cleaned.length <= LIMITS.logLength) return cleaned;
  const room = LIMITS.logLength - 60;
  if (keep === 'end') {
    const tail = cleaned.slice(-room);
    return `[earlier output is left out]\n${tail.slice(tail.indexOf('\n') + 1)}`;
  }
  const head = cleaned.slice(0, room);
  return `${head.slice(0, Math.max(head.lastIndexOf('\n'), room / 2))}\n[later output is left out]`;
}

// ── Test results in the output ─────────────────────────────────────────

/**
 * Reads counts and failures from the output of node:test, Vitest and Jest. Several runs in one
 * output, as in a repository with workspaces, are added up. Returns null when there is nothing it
 * can read; a summary whose numbers do not add up counts as unreadable.
 */
export function readTestOutput(text) {
  const lines = text.split('\n').map((line) => line.slice(0, LIMITS.lineLength));
  const runs = [
    ...nodeTestRuns(lines),
    ...vitestRuns(lines),
    ...jestRuns(lines),
    ...emptyRuns(lines),
  ];
  if (!runs.length) return null;
  const sum = (key) => runs.reduce((total, run) => total + run[key], 0);
  const failures = [
    ...nodeSpecFailures(lines),
    ...tapFailures(lines),
    ...vitestFailures(lines),
    ...jestFailures(lines),
  ];
  const seen = new Set();
  return {
    total: sum('total'),
    passed: sum('passed'),
    failed: sum('failed'),
    skipped: sum('skipped'),
    failures: failures.filter(({ file, line, name }) => {
      const key = JSON.stringify([file, line, name]);
      return !seen.has(key) && seen.add(key);
    }),
  };
}

const addsUp = (run) => run.total === run.passed + run.failed + run.skipped;

/** "ℹ tests 9" and the lines below it; "# tests 9" in the TAP format of older versions. */
function nodeTestRuns(lines) {
  const runs = [];
  const read = (index) => /^(?:ℹ|#) ([a-z_]+) (\d+)(?:\.\d+)?$/.exec(lines[index] ?? '');
  for (let i = 0; i < lines.length; i++) {
    if (read(i)?.[1] !== 'tests') continue;
    const counts = {};
    for (let entry; (entry = read(i)) && !Object.hasOwn(counts, entry[1]); i++) {
      counts[entry[1]] = Number(entry[2]);
    }
    i--;
    const { tests, pass = 0, fail = 0, cancelled = 0, skipped = 0, todo = 0 } = counts;
    runs.push({ total: tests, passed: pass, failed: fail + cancelled, skipped: skipped + todo });
  }
  return runs.filter(addsUp);
}

/** "      Tests  2 failed | 5 passed | 1 skipped (8)" */
function vitestRuns(lines) {
  return lines.flatMap((line) => {
    const summary = /^ {1,12}Tests {2}(\S.*)$/.exec(line);
    if (!summary) return [];
    if (summary[1] === 'no tests') return [emptyRun()];
    const [, list, total] = /^(.+) \((\d+)\)$/.exec(summary[1]) ?? [];
    return list ? countedRun(list.split(' | '), Number(total)) : [];
  });
}

/** "Tests:       1 failed, 2 skipped, 10 passed, 13 total" */
function jestRuns(lines) {
  return lines.flatMap((line) => {
    const summary = /^Tests: {1,12}(?:(.+), )?(\d+) total$/.exec(line);
    return summary ? countedRun(summary[1]?.split(', ') ?? [], Number(summary[2])) : [];
  });
}

const emptyRun = () => ({ total: 0, passed: 0, failed: 0, skipped: 0 });
const COUNTED_AS = {
  passed: 'passed',
  // A test that is expected to fail and does is a success.
  'expected fail': 'passed',
  failed: 'failed',
  skipped: 'skipped',
  pending: 'skipped',
  disabled: 'skipped',
  todo: 'skipped',
};

function countedRun(parts, total) {
  const run = { ...emptyRun(), total };
  for (const part of parts) {
    const [, count, word] = /^(\d+) ([a-z ]+)$/.exec(part) ?? [];
    if (!Object.hasOwn(COUNTED_AS, word ?? '')) return [];
    run[COUNTED_AS[word]] += Number(count);
  }
  return addsUp(run) ? [run] : [];
}

const emptyRuns = (lines) =>
  lines.some((line) => /^No test(?: file)?s found, exiting with code [01]$/.test(line))
    ? [emptyRun()]
    : [];

const slashes = (file) =>
  file
    .replaceAll('\\', '/')
    .replace(/^file:\/+/, '')
    .replace(/^\.\//, '');
const unquoted = (text) => text.replace(/^(['"`])(.*)\1$/, '$2');
const isStackLine = (line) => /^\s+at (?:async |new )?\S/.test(line);

/** Line numbers are only given for the test file itself, because that is the file that is named. */
function failure(file, line, name, message) {
  return {
    ...(file ? { file: slashes(file) } : {}),
    ...(line > 0 ? { line: Number(line) } : {}),
    name: name.trim() || 'unnamed test',
    message: unquoted(message.join('\n').trim()),
  };
}

/** The list that node:test prints below "✖ failing tests:". */
function nodeSpecFailures(lines) {
  const failures = [];
  let inList = false;
  let place = null;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i] === '✖ failing tests:') {
      inList = true;
      continue;
    }
    if (!inList || lines[i] === '') continue;
    const at = /^test at (.+):(\d+):\d+$/.exec(lines[i]);
    const title = /^✖ (.*) \([\d.]+ms\)$/.exec(lines[i]);
    if (at) place = at;
    // Anything else belongs to what ran afterwards, where a ✖ can also be a suite.
    inList = Boolean(at || title);
    if (!title) continue;
    const details = [];
    while (i + 1 < lines.length && /^(?: {2}|$)/.test(lines[i + 1]))
      details.push(lines[++i].slice(2));
    const stack = details.findIndex(isStackLine);
    failures.push(
      failure(place?.[1], place?.[2], title[1], stack < 0 ? details : details.slice(0, stack)),
    );
    place = null;
  }
  return failures;
}

/** "not ok 2 - name" and the block below it, as printed by node:test before version 23. */
function tapFailures(lines) {
  const failures = [];
  for (let i = 0; i < lines.length; i++) {
    const title = /^( *)not ok \d+ - (.*)$/.exec(lines[i]);
    // A todo test may fail. Nobody expects it to pass yet.
    if (!title || / # TODO\b/.test(title[2])) continue;
    const indent = `${title[1]}  `;
    if (lines[i + 1] !== `${indent}---`) continue;
    const block = [];
    for (i += 2; i < lines.length && lines[i] !== `${indent}...`; i++)
      block.push(lines[i].slice(indent.length));
    // A suite or a parent test that only failed because of the tests in it is not another failure.
    if (block.includes("failureType: 'subtestsFailed'")) continue;
    const at = /^(.+):(\d+):\d+$/.exec(tapValue(block, 'location').join(' '));
    const name = title[2].replace(/ # .*$/, '').replace(/\\([\\#])/g, '$1');
    failures.push(failure(at?.[1], at?.[2], name, tapValue(block, 'error')));
  }
  return failures;
}

function tapValue(block, key) {
  const start = block.findIndex((line) => line.startsWith(`${key}: `));
  if (start < 0) return [];
  const value = block[start].slice(key.length + 2);
  if (!value.startsWith('|-')) {
    // Written as a JavaScript string, where a Windows path has two backslashes in a row.
    return [unquoted(value).replace(/\\(.)/g, (_, char) => (char === 'n' ? '\n' : char))];
  }
  const rest = block.slice(start + 1);
  const end = rest.findIndex((line) => line !== '' && !line.startsWith('  '));
  return (end < 0 ? rest : rest.slice(0, end)).map((line) => line.slice(2));
}

/** " FAIL  file > suite > name". Tests that failed with the same error share one message. */
function vitestFailures(lines) {
  const failures = [];
  for (let i = 0; i < lines.length; i++) {
    const titles = [];
    for (let title; (title = /^ FAIL {2}(\S.*)$/.exec(lines[i] ?? '')); i++) titles.push(title[1]);
    if (!titles.length) continue;
    const message = [];
    const places = new Map();
    let inMessage = true;
    for (; i < lines.length && !/^(?:⎯{4}| FAIL {2})/.test(lines[i]); i++) {
      const at = /^ ❯ (?:.* )?([^\s:]+):(\d+):\d+$/.exec(lines[i]);
      if (at && !places.has(at[1])) places.set(at[1], at[2]);
      if (/^ ❯ /.test(lines[i])) inMessage = false;
      if (inMessage) message.push(lines[i]);
    }
    i--;
    for (const title of titles) {
      const [file, ...names] = title.replace(/^\|[^|]{1,200}\| /, '').split(' > ');
      const broken = / \[ .* \]$/.exec(file);
      const path = broken ? file.slice(0, broken.index) : file;
      failures.push(
        failure(path, places.get(path), names.join(' > ') || 'the file could not be run', message),
      );
    }
  }
  return failures;
}

/** "  ● suite › name" below "FAIL path/to/file". */
function jestFailures(lines) {
  const failures = [];
  let file = null;
  for (let i = 0; i < lines.length; i++) {
    const heading = /^(PASS|FAIL) (.+?)(?: \([\d.]+ m?s\))?$/.exec(lines[i]);
    if (heading) file = heading[1] === 'FAIL' ? heading[2] : null;
    if (/^Test Suites: /.test(lines[i])) file = null;
    const title = file && /^ {2}● (.+)$/.exec(lines[i]);
    if (!title || title[1] === 'Console') continue;
    const block = [];
    while (i + 1 < lines.length && /^(?: {4}|$)/.test(lines[i + 1]))
      block.push(lines[++i].slice(4));
    const end = block.findIndex((line) => isStackLine(line) || /^\s*>?\s*\d+ \|/.test(line));
    const at = block
      .map((line) => /\(?([^\s()]+):(\d+):\d+\)?$/.exec(line))
      .find((m) => m?.[1] === file);
    const broken = title[1] === 'Test suite failed to run';
    failures.push(
      failure(
        file,
        at?.[2],
        broken ? 'the file could not be run' : title[1],
        end < 0 ? block : block.slice(0, end),
      ),
    );
  }
  return failures;
}

/** "src/a.ts(3,5): error TS2322: …" and the form that tsc prints in a terminal. */
export function readTypeErrors(text) {
  return text.split('\n').flatMap((line) => {
    if (!line.includes('error TS')) return [];
    const found =
      /^(\S.{0,1000}?)(?:\((\d+),\d+\): |:(\d+):\d+ - )error TS\d+: (.*)$/.exec(line) ??
      /^()()()error TS\d+: (.*)$/.exec(line);
    if (!found) return [];
    const [, file, line1, line2, message] = found;
    return [{ place: file ? `${slashes(file)}:${line1 ?? line2}` : null, message }];
  });
}

// ── Verdicts ───────────────────────────────────────────────────────────

/** The commands of a check in the order in which they run. */
function stepsOf({ kind, command, downCommand }) {
  if (kind !== 'migration_up_down') return [{ name: 'The command', command }];
  const up = { name: 'Up', command };
  if (!downCommand || downCommand.trim() === command.trim()) return [up];
  return [up, { name: 'Down', command: downCommand }, { name: 'Up after down', command }];
}

/**
 * Says why a command could not do its work, or null when it did run. A shell that does not find a
 * program, for example inside a script of package.json, says so in its last lines.
 */
function notStarted({ exitCode, error, output }) {
  if (error) return `The command could not be started (${error}), so this check did not run.`;
  const lastLines = output.trimEnd().split('\n').slice(-8).join('\n');
  const missing =
    exitCode === 127
      ? /(?:^|\n)(?:\S+: )?(?:line )?(?:\d+: )?([^\s:]+): (?:command )?not found/.exec(lastLines)
      : WINDOWS && exitCode !== 0
        ? /(?:^|\n)'([^'\n]{1,200})' is not recognized as an internal or external command/.exec(
            lastLines,
          )
        : null;
  if (!missing && exitCode !== 127) return null;
  const name = missing ? `"${missing[1]}"` : 'a program';
  return `The command needs ${name}, which is not installed here, so this check did not run.`;
}

const endedText = ({ exitCode, signal }) => {
  if (signal === 'SIGKILL' || exitCode === 137) {
    return 'was killed, which often means that the machine ran out of memory';
  }
  return signal ? `was ended by the signal ${signal}` : `ended with exit code ${exitCode}`;
};

/** Turns what the last command did into a status and a sentence about it. */
function judge(check, step, outcome, limit) {
  const unfinished = stopText(step.name, outcome, limit);
  const tests = KINDS[check.kind].countsTests ? readTestOutput(outcome.output) : null;
  const reason = tests?.total ? null : notStarted(outcome);
  if (reason) return { status: 'not_run', summary: reason };
  if (KINDS[check.kind].countsTests) {
    return judgeTests(tests, outcome, unfinished, check.testFiles ?? []);
  }
  if (unfinished) return { status: 'unknown', summary: unfinished };
  if (outcome.exitCode !== 0) {
    const errors = check.kind === 'typecheck' ? readTypeErrors(outcome.output) : [];
    if (!errors.length) return { status: 'failed', summary: `${step.name} ${endedText(outcome)}.` };
    const [{ place, message }] = errors;
    const first = `${errors.length > 1 ? 'The first: ' : ''}${place ? `${place}: ` : ''}${message}`;
    return {
      status: 'failed',
      summary: `The type checker reported ${plural(errors.length, 'error')}. ${first}`,
    };
  }
  if (check.kind !== 'migration_up_down') {
    return { status: 'passed', summary: `The ${KINDS[check.kind].name} finished without errors.` };
  }
  if (step.name !== 'Up') {
    return { status: 'passed', summary: 'Up, down and up again ran without errors.' };
  }
  return {
    status: 'passed',
    summary: check.downCommand
      ? 'The same command is declared for up and down. It ran once and ended without errors.'
      : 'Up ran without errors. Going down was not tested, because no migrateDown command is declared.',
  };
}

/** Why a command has no result although it was started, or null when it ended by itself. */
function stopText(name, { stopReason }, limit) {
  if (stopReason === 'timedOut') {
    return `${name} did not finish within ${limit} and was stopped, so there is no result.`;
  }
  if (stopReason === 'flooded') {
    const size = `${LIMITS.outputOnDisk / 1024 / 1024} MB`;
    return `${name} wrote more than ${size} of output and was stopped, so there is no result.`;
  }
  return stopReason ? 'The runner was stopped while this check was running.' : null;
}

function judgeTests(tests, outcome, unfinished, testFiles) {
  const ok = outcome.exitCode === 0;
  if (!tests) {
    if (unfinished) return { status: 'unknown', summary: unfinished };
    if (!ok) return { status: 'failed', summary: `The command ${endedText(outcome)}.` };
    return {
      status: 'passed',
      summary:
        'The command succeeded. Its output has no test counts that can be read, so none are given.',
    };
  }
  // Failures in the tests that reach the change are the ones to see first, also when the list is cut.
  const reaching = new Set(testFiles);
  const failures = [...tests.failures].sort((a, b) => reaching.has(b.file) - reaching.has(a.file));
  const listed = failures.slice(0, LIMITS.failures);
  const counts = { ...tests, failures: listed };
  const result = (status, ...sentences) => ({
    status,
    summary: [...sentences, outcome.cut && 'The output is very long, so only its end was counted.']
      .filter(Boolean)
      .join(' '),
    tests: counts,
  });

  if (tests.failed > 0) {
    return result(
      'failed',
      tests.total === 1
        ? 'The only test failed.'
        : `${tests.failed} of ${tests.total} tests failed.`,
      listed.length < failures.length && `${listed.length} of them are listed.`,
      unfinished || (ok && 'The command itself reported success.'),
    );
  }
  if (unfinished) return result('unknown', unfinished);
  if (!ok) {
    const broken = failures.length > 0 && `${plural(failures.length, 'error')} outside of a test.`;
    const ran =
      tests.passed > 0 ? `${plural(tests.passed, 'test')} passed, but the` : 'No test ran. The';
    return result('failed', `${ran} command ${endedText(outcome)}.`, broken);
  }
  if (tests.total === 0) return result('not_run', 'The command succeeded but ran no tests.');
  if (tests.passed === 0)
    return result('not_run', 'Every test was skipped, so nothing was tested.');
  if (tests.skipped > 0) {
    return result(
      'passed',
      `${tests.passed} of ${tests.total} tests passed, ${tests.skipped} ${tests.skipped === 1 ? 'was' : 'were'} skipped.`,
    );
  }
  return result(
    'passed',
    tests.total === 1 ? 'The only test passed.' : `All ${tests.total} tests passed.`,
  );
}

// ── Run ────────────────────────────────────────────────────────────────

async function runCheck(check, session) {
  const { clean, deadline, minutes } = session;
  const notRun = (summary) => ({ status: 'not_run', summary });
  if (!check.command?.trim())
    return notRun('bifrost.config.json declares no command for this check.');

  const steps = stepsOf(check);
  let programs;
  try {
    // All of them first: a typing error in the second command must not be found with a migrated database.
    programs = steps.map((step) => resolveProgram(splitCommand(step.command), session));
  } catch (error) {
    return notRun(`${error.message} This check did not run.`);
  }
  const left = Math.floor((deadline - Date.now()) / 1000);
  if (left < 1) {
    return notRun(
      `The ${plural(minutes, 'minute')} for all checks were used up before this one could start.`,
    );
  }
  const own = check.timeoutSeconds ?? LIMITS.defaultSeconds;
  const limit =
    own <= left
      ? plural(own, 'second')
      : `the ${plural(left, 'second')} that were left of the ${plural(minutes, 'minute')} for all checks`;
  const until = Date.now() + Math.min(own, left) * 1000;

  const log = [];
  const started = new Date();
  let step;
  let outcome;
  for (const [index, program] of programs.entries()) {
    step = steps[index];
    outcome = await execute(program, Math.max(1, until - Date.now()), session);
    outcome.output = clean.paths(plainText(outcome.output));
    if (steps.length > 1) log.push(`$ ${step.command}`);
    log.push(outcome.output);
    if (outcome.note) log.push(`[${outcome.note}]`);
    if (outcome.exitCode !== 0) break;
  }
  const finished = new Date();
  const { tests, ...verdict } = judge(check, step, outcome, limit);
  return {
    ...verdict,
    command: steps.map(({ command }) => command).join(' && '),
    exitCode: outcome.exitCode,
    startedAt: started.toISOString(),
    finishedAt: finished.toISOString(),
    durationMs: finished - started,
    ...(tests ? { tests: cleanTests(tests, clean) } : {}),
    logExcerpt: excerptOf(log.join('\n'), clean, check.kind === 'typecheck' ? 'start' : 'end'),
  };
}

/** Cut twice: roughly before cleaning, so that it stays fast, and exactly afterwards. */
const cleanText = (text, max, clean) => shorten(clean.secrets(text.slice(0, max * 3)), max);

function cleanTests(tests, clean) {
  return {
    ...tests,
    failures: tests.failures.map(({ file, line, name, message }) => ({
      ...(file ? { file: cleanText(file, LIMITS.nameLength, clean) } : {}),
      ...(line ? { line } : {}),
      name: cleanText(name, LIMITS.nameLength, clean),
      message: cleanText(message, LIMITS.messageLength, clean),
    })),
  };
}

/** The commit that is checked out here. Throws what git says when it cannot tell. */
function checkedOutCommit(cwd, env) {
  const { file, args } = resolveProgram(['git', 'rev-parse', '--verify', 'HEAD'], { cwd, env });
  return new Promise((resolve, reject) => {
    const options = { cwd, env, windowsHide: true, timeout: 30_000 };
    execFile(file, args, options, (error, stdout, stderr) => {
      if (!error) return resolve(stdout.trim());
      const reason = stderr.trim().split('\n')[0] || error.code || 'no answer';
      reject(new Error(`git could not say which commit is checked out: ${reason}`));
    });
  });
}

/** Why no check can run here at all, or null. */
async function obstacle(request, { cwd, env }) {
  const outcome = setting('BIFROST_SETUP_OUTCOME');
  if (outcome && outcome !== 'success' && outcome !== 'skipped') {
    const log = await readFile(setting('BIFROST_SETUP_LOG'), 'utf8').catch(() => '');
    return { summary: 'Installing the dependencies failed, so this check did not run.', log };
  }
  try {
    const commit = await checkedOutCommit(cwd, env);
    if (commit === request.headSha) return null;
    return {
      summary: `The checkout is at ${commit.slice(0, 12)} and not at ${request.headSha.slice(0, 12)}, so this check did not run.`,
    };
  } catch (error) {
    return { summary: `${error.message}. This check did not run.` };
  }
}

function environmentInfo() {
  const [server, repository, run] = ['SERVER_URL', 'REPOSITORY', 'RUN_ID'].map((name) =>
    setting(`GITHUB_${name}`),
  );
  return {
    runner: setting('GITHUB_ACTIONS') === 'true' ? 'github-actions' : 'local',
    nodeVersion: process.version,
    os: `${os.type()} ${os.release()} ${process.arch}`,
    ...(server && repository && run
      ? { runUrl: `${server}/${repository}/actions/runs/${run}` }
      : {}),
  };
}

/** Written to a new file that then takes the place of the old one, so nobody reads half a result. */
async function writeResults(file, results) {
  const temporary = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  await writeFile(temporary, JSON.stringify(results), { flag: 'wx' });
  for (let attempt = 1; ; attempt++) {
    try {
      return await rename(temporary, file);
    } catch (error) {
      // Windows refuses while somebody, for example a virus scanner, has the old file open.
      if (attempt < 30 && ['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) {
        await sleep(100);
        continue;
      }
      await rm(temporary, { force: true });
      throw error;
    }
  }
}

/** Runs all checks of a request one after the other and saves after each of them. */
async function runAll(request, { cwd, resultsFile, stopped, isStopped }) {
  const save = (results) => writeResults(resultsFile, results);
  const passOn = setting('BIFROST_PASS_ENV')
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
  const env = childEnvironment(process.env, passOn);
  const clean = createCleaner({ cwd, env });
  const minutes = Number(setting('BIFROST_MAX_MINUTES')) || LIMITS.defaultMinutes;
  const started = Date.now();
  const results = {
    protocolVersion: 1,
    runId: request.runId,
    repoKey: request.repoKey,
    headSha: request.headSha,
    startedAt: new Date(started).toISOString(),
    finishedAt: new Date(started).toISOString(),
    environment: environmentInfo(),
    /** False in the file of a run that was cut off. Then the rest says that it did not run. */
    complete: false,
    checks: request.checks.map(({ checkId, kind, command }) => ({
      checkId,
      kind,
      category: KINDS[kind].category,
      status: 'not_run',
      ...(command ? { command } : {}),
      summary: 'The runner was stopped before this check could run.',
    })),
  };
  const store = async (index, result) => {
    const summary = cleanText(clean.paths(result.summary), LIMITS.summaryLength, clean);
    results.checks[index] = { ...results.checks[index], ...result, summary };
    results.finishedAt = new Date().toISOString();
    await save(results);
    const time =
      result.durationMs === undefined ? '' : ` after ${(result.durationMs / 1000).toFixed(1)} s`;
    // Nothing from the output of a command belongs here: GitHub reads commands from this log.
    console.log(`${KINDS[results.checks[index].kind].name}: ${result.status}${time}`);
  };

  await save(results);
  const problem = await obstacle(request, { cwd, env });
  if (problem) {
    const logExcerpt = problem.log && excerptOf(clean.paths(plainText(problem.log)), clean);
    for (const index of request.checks.keys()) {
      await store(index, {
        status: 'not_run',
        summary: problem.summary,
        ...(logExcerpt ? { logExcerpt } : {}),
      });
    }
  } else if (request.checks.length > 0) {
    const trees = await startTreeKeeper();
    const deadline = started + minutes * 60_000;
    const session = { cwd, env, clean, trees, stopped, minutes, deadline, workFile: resultsFile };
    try {
      for (const [index, check] of request.checks.entries()) {
        if (isStopped()) break;
        await store(index, await runCheck(check, session));
      }
    } finally {
      trees.close();
    }
  }
  if (isStopped()) return false;
  results.complete = true;
  await save(results);
  return true;
}

async function main([requestFile, resultsFile, ...rest]) {
  if (!requestFile || !resultsFile || rest.length) {
    throw new Error('Usage: node bifrost-runner.mjs <request.json> <results.json>');
  }
  const size = statSync(requestFile).size;
  if (size > LIMITS.requestBytes) throw new Error(`The request is too large (${size} bytes).`);
  const request = parseRequest(await readFile(requestFile, 'utf8'));

  let stop;
  let halted = false;
  const stopped = new Promise((resolve) => (stop = resolve));
  for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(name, () => {
      halted = true;
      stop();
    });
  }
  const finished = await runAll(request, {
    cwd: process.cwd(),
    resultsFile: path.resolve(resultsFile),
    stopped,
    isStopped: () => halted,
  });
  if (!finished) throw new Error('The run was stopped before its end.');
}

const [, started, ...argv] = process.argv;
if (started && import.meta.url === pathToFileURL(realpathSync(started)).href) {
  if (argv[0] === GATE) waitAtGate();
  else
    main(argv).then(
      () => process.exit(0),
      (error) => {
        console.error(error.message);
        process.exit(1);
      },
    );
}
