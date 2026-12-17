/**
 * The lines of examples/demo-api and examples/demo-web that the bug is made of, with their real
 * line numbers. A test compares each one with the file it comes from, in all three versions.
 */

/** Commits of customer-api: main, the rename, and the commit that keeps both names. */
export type Commit = 'main' | 'renamed' | 'both';

export interface Excerpt {
  file: string;
  from: number;
  lines: string[];
}

/** A place that evidence points to, such as UserCard.tsx:8. */
export interface Spot {
  file: string;
  line: number;
}
export const spotId = ({ file, line }: Spot) => `${file}:${line}`;

const SERVICE = 'src/services/userService.ts';
const CARD = 'src/components/UserCard.tsx';
const LIST = 'src/components/UserList.tsx';

const RENAMED = 'fullName: string;';
const ALIAS = 'name: string; // Deprecated alias of fullName, kept until no consumer reads it.';

/** The response type and the function that fills it. The fix adds a line to both. */
function service(types: string[], values: string[]): Excerpt[] {
  const shift = types.length - 1;
  return [
    {
      file: SERVICE,
      from: 13,
      lines: [
        'export interface UserResponse {',
        '  id: string;',
        ...types.map((t) => `  ${t}`),
        '  email: string;',
        "  plan: 'free' | 'pro';",
        '}',
      ],
    },
    {
      file: SERVICE,
      from: 33 + shift,
      lines: [
        'export function toUserResponse(doc: UserDocumentLike): UserResponse {',
        '  return {',
        '    id: String(doc._id),',
        ...values.map((v) => `    ${v}`),
        '    email: doc.email,',
        '    plan: normalizePlan(doc.plan),',
        '  };',
      ],
    },
  ];
}

export const API_CODE: Record<Commit, Excerpt[]> = {
  main: service(['name: string;'], ['name: doc.name,']),
  renamed: service([RENAMED], ['fullName: doc.fullName,']),
  both: service([RENAMED, ALIAS], ['fullName: doc.fullName,', 'name: doc.fullName,']),
};

export const WEB_CODE: Excerpt[] = [
  {
    file: CARD,
    from: 5,
    lines: [
      'export function UserCard({ user }: { user: User }) {',
      '  return (',
      '    <article aria-labelledby="user-name">',
      '      <span aria-hidden="true">{initials(user.name)}</span>',
      '      <h1 id="user-name">{user.name}</h1>',
    ],
  },
  {
    file: LIST,
    from: 13,
    lines: [
      '      {users.map((user) => (',
      '        <li key={user.id}>',
      '          <button type="button" onClick={() => onSelect(user.id)}>',
      '            {user.name}',
      '          </button>',
    ],
  },
];

/** Where the web app reads the field, and where the API builds it, as E-001 and E-002 say. */
export const READS: Spot[] = [
  { file: CARD, line: 8 },
  { file: CARD, line: 9 },
  { file: LIST, line: 16 },
];
export const BUILT: Spot = { file: SERVICE, line: 15 };

export const COMMITS: Array<{
  id: Commit;
  sha: string;
  subject: string;
  /** What happened, for readers who do not know what a commit is. */
  label: string;
  says: string;
}> = [
  {
    id: 'main',
    sha: '63908a4',
    subject: 'main, before the change',
    label: 'Before the change',
    says: 'Both sides call it “Name”, so the website shows every customer correctly.',
  },
  {
    id: 'renamed',
    sha: 'ad6f78d',
    subject: 'Rename name to fullName in user responses',
    label: '“Name” becomes “Full name”',
    says: 'The records system now says “Full name”. The website still looks for “Name” and finds nothing.',
  },
  {
    id: 'both',
    sha: '06e5cb6',
    subject: 'Keep name as a deprecated alias',
    label: 'The fix: send both labels',
    says: 'The name is sent under both labels, so the website works again.',
  },
];
