import type { Role } from '@bifrost/shared';
import { stableId } from '../ids';

/** Fictional people. Every address is on example.com, which is reserved for documentation. */

export interface Person {
  id: string;
  name: string;
  login: string;
  email: string;
  role: Role;
  joinedDaysAgo: number;
}

const person = (name: string, login: string, role: Role, joinedDaysAgo: number): Person => ({
  id: stableId(`user:${login}`),
  name,
  login,
  email: `${name.toLowerCase().replace(/ /g, '.')}@example.com`,
  role,
  joinedDaysAgo,
});

export const PEOPLE = {
  robin: person('Robin Ekdahl', 'robin-ekdahl', 'owner', 210),
  mara: person('Mara Lindqvist', 'mlindqvist', 'admin', 208),
  tobias: person('Tobias Okafor', 'tokafor', 'reviewer', 190),
  ines: person('Ines Carvalho', 'inescarvalho', 'reviewer', 164),
  kenji: person('Kenji Watabe', 'kwatabe', 'developer', 151),
  nadia: person('Nadia Haddad', 'nhaddad', 'developer', 133),
  jonas: person('Jonas Feldt', 'jfeldt', 'developer', 97),
  sol: person('Sol Marchetti', 'smarchetti', 'viewer', 41),
} satisfies Record<string, Person>;

export type PersonKey = keyof typeof PEOPLE;
