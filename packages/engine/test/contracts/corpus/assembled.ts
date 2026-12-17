import type { Pair } from './run';

/**
 * Untyped producers that put the answer together in several steps. No declared type describes what
 * is sent, so a missed step turns into a removed field that nobody is told about.
 */

const WEB = (reads: string) => ({
  'src/report.js': `export async function report() {
  const res = await fetch('/api/reports');
  if (!res.ok) throw new Error('failed');
  const body = await res.json();
  ${reads}
}
`,
});

export const assembled: Pair[] = [
  {
    name: 'a list filled in a callback',
    endpoint: 'GET /api/reports',
    api: {
      'src/app.js': `import express from 'express';
import { rows } from './store.js';
const app = express();
app.get('/api/reports', async (req, res) => {
  const out = [];
  rows.forEach((row) => {
    out.push({ id: row.id, name: row.title, total: row.lines.length });
  });
  res.json(out);
});
`,
      'src/store.js': `export const rows = [{ id: 1, title: 'May', lines: [2, 3] }];
`,
    },
    web: WEB('return body.map((r) => r.name + r.total);'),
    reads: ['name', 'total'],
    changes: [
      {
        title: 'renames a field of the entries',
        edits: { 'src/app.js': [['name: row.title', 'label: row.title']] },
        expect: 'failed',
        fields: ['name'],
      },
      {
        title: 'adds a field to the entries',
        edits: { 'src/app.js': [['name: row.title', 'name: row.title, paid: true']] },
        expect: 'passed',
      },
      {
        title: 'fills the list in a loop instead',
        edits: {
          'src/app.js': [
            ['rows.forEach((row) => {', 'for (const row of rows) {'],
            ['  });\n  res.json', '  }\n  res.json'],
          ],
        },
        expect: 'passed',
      },
    ],
  },
  {
    name: 'entries completed before they are added to a nested list',
    endpoint: 'GET /api/reports',
    api: {
      'src/app.js': `const express = require('express');
const { rows } = require('./store');
const app = express();
app.get('/api/reports', (req, res) => {
  const body = { items: [] };
  for (const row of rows) {
    const item = { id: row.id };
    item.title = row.title;
    body.items.push(item);
  }
  body.count = body.items.length;
  res.json(body);
});
`,
      'src/store.js': `exports.rows = [{ id: 1, title: 'May' }];
`,
    },
    web: WEB("return body.count + body.items.map((item) => item.title).join(', ');"),
    reads: ['count', 'items', 'items.title'],
    changes: [
      {
        title: 'no longer sets the title',
        edits: { 'src/app.js': [['    item.title = row.title;\n', '']] },
        expect: 'failed',
        fields: ['items.title'],
      },
      {
        title: 'no longer counts',
        edits: { 'src/app.js': [['  body.count = body.items.length;\n', '']] },
        expect: 'failed',
        fields: ['count'],
      },
      {
        title: 'writes the entry in one step',
        edits: {
          'src/app.js': [
            ['{ id: row.id };\n    item.title = row.title;', '{ id: row.id, title: row.title };'],
          ],
        },
        expect: 'passed',
      },
    ],
  },
  {
    name: 'a variable that gets a second value',
    endpoint: 'GET /api/reports',
    api: {
      'src/app.js': `import express from 'express';
import { load } from './store.js';
const app = express();
app.get('/api/reports', async (req, res) => {
  let report = await load();
  res.json(report);
});
`,
      'src/store.js': `export const load = async () => ({ id: 1, title: 'May', owner: 'ada' });
`,
    },
    web: WEB('return body.title + body.owner;'),
    reads: ['owner', 'title'],
    changes: [
      {
        title: 'sends a selection of the fields',
        edits: {
          'src/app.js': [
            ['  res.json', '  report = { id: report.id, title: report.title };\n  res.json'],
          ],
        },
        expect: 'failed',
        fields: ['owner'],
      },
      {
        title: 'removes a field through another name',
        edits: {
          'src/app.js': [
            ['  res.json', '  const sent = report;\n  delete sent.owner;\n  res.json'],
          ],
        },
        expect: 'failed',
        fields: ['owner'],
      },
      {
        title: 'removes a field and loads the report again',
        edits: {
          'src/app.js': [
            ['  res.json', '  delete report.owner;\n  report = await load();\n  res.json'],
          ],
        },
        expect: 'passed',
      },
      {
        title: 'removes a field whose name is only known later',
        edits: {
          'src/app.js': [
            ['  res.json', '  Reflect.deleteProperty(report, req.query.hide);\n  res.json'],
          ],
        },
        expect: 'unknown',
      },
    ],
  },
];
