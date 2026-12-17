import type { Octokit } from '@octokit/rest';

/**
 * Octokit hides a connection that breaks off while an answer is read: it returns the text it has got
 * so far, often none, instead of the object. Taken for an answer, that would be a repository without
 * a name or a workflow run without a title.
 */
export function withCompleteAnswers(octokit: Octokit): Octokit {
  octokit.hook.after('request', ({ data, headers }) => {
    if (typeof data === 'string' && /^application\/json\b/.test(headers['content-type'] ?? '')) {
      throw new Error('the connection broke off while the answer was read');
    }
  });
  return octokit;
}
