import { useHasRole } from '@/components/domain/permissions';

/** Somebody who may only read is not who these wait for. */
export const useOverviewTitle = () =>
  useHasRole('developer') ? 'What needs you now' : 'What is waiting now';
