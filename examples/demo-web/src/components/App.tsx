import { useEffect, useState } from 'react';
import { getUser, listUsers, type User } from '../api/users.ts';
import { UserCard } from './UserCard.tsx';
import { UserList } from './UserList.tsx';

export function App() {
  const [users, setUsers] = useState<User[]>([]);
  const [selected, setSelected] = useState<User | null>(null);
  const [error, setError] = useState<string | null>(null);

  const report = (cause: unknown) =>
    setError(cause instanceof Error ? cause.message : 'Something went wrong');

  useEffect(() => {
    const controller = new AbortController();
    listUsers(controller.signal)
      .then(setUsers)
      .catch((cause: unknown) => {
        // Leaving the page cancels the request, which is not an error worth showing.
        if (!controller.signal.aborted) report(cause);
      });
    return () => controller.abort();
  }, []);

  const select = (id: string) => {
    setError(null);
    getUser(id).then(setSelected).catch(report);
  };

  return (
    <main>
      {error !== null && <p role="alert">{error}</p>}
      <UserList users={users} onSelect={select} />
      {selected !== null && <UserCard user={selected} />}
    </main>
  );
}
