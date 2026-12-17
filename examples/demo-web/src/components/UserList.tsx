import type { User } from '../api/users.ts';

interface Props {
  users: User[];
  onSelect: (id: string) => void;
}

/** All users, in the order the API returns them. */
export function UserList({ users, onSelect }: Props) {
  if (users.length === 0) return <p>No users yet.</p>;
  return (
    <ul>
      {users.map((user) => (
        <li key={user.id}>
          <button type="button" onClick={() => onSelect(user.id)}>
            {user.name}
          </button>
        </li>
      ))}
    </ul>
  );
}
