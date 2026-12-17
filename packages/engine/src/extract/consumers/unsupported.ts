import type { ExtractContext } from '../core/context';
import type { ModuleInfo } from '../../types';

/**
 * Libraries that send requests in ways the engine does not read. Without a word about them, an
 * application built on one of them would look like an application that uses no endpoint at all.
 */

const LIBRARIES: ReadonlyArray<[specifier: RegExp, name: string]> = [
  [/^@reduxjs\/toolkit\/query(?:\/react)?$/, 'RTK Query'],
  [/^(?:@apollo\/client|apollo-client|graphql-request|urql|@urql\/.+)(?:\/.*)?$/, 'GraphQL'],
  [/^@trpc\/.+$/, 'tRPC'],
  [/^(?:jquery|axios-hooks|react-refetch|request|request-promise|needle|@nestjs\/axios)$/, ''],
  [/^@?openapi-fetch$|^@hey-api\/client-.+$|^openapi-react-query$/, ''],
];

export function reportUnsupported(ctx: ExtractContext, modules: readonly ModuleInfo[]): void {
  const seen = new Set<string>();
  for (const module of modules) {
    if (module.isTest) continue;
    for (const { specifier, line } of module.imports) {
      const library = LIBRARIES.find(([pattern]) => pattern.test(specifier));
      if (!library || seen.has(specifier)) continue;
      seen.add(specifier);
      ctx.sink.add(
        'warning',
        'unknown_consumer_type',
        `Requests made with ${library[1] || specifier} are not analysed, so changes to the endpoints they use are not checked.`,
        { repoKey: module.repoKey, file: module.file, line },
      );
    }
  }
}
