import type { User } from '../api/users.ts';
import { initials } from '../lib/initials.ts';

/** Details of one user. */
export function UserCard({ user }: { user: User }) {
  return (
    <article aria-labelledby="user-name">
      <span aria-hidden="true">{initials(user.name)}</span>
      <h1 id="user-name">{user.name}</h1>
      <p>
        <a href={`mailto:${user.email}`}>{user.email}</a>
      </p>
      <p>
        <a href={`tel:${user.phone}`}>{user.phone}</a>
      </p>
      <p>{user.plan === 'pro' ? 'Pro plan' : 'Free plan'}</p>
    </article>
  );
}
