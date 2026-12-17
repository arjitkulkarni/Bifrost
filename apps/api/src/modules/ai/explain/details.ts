import { z } from 'zod';

/**
 * The parts of `EvidenceRecord.details` that an explanation reads.
 *
 * Details are an open record, and stored evidence can be older than this code. So every reader
 * checks the shape first; whoever gets no match restates the evidence in its own words instead.
 */

/** The database stores a missing value inside details as null. */
const maybe = <T extends z.ZodType>(type: T) => type.nullish().transform((v) => v ?? undefined);
const many = <T extends z.ZodType>(type: T) =>
  z
    .array(type)
    .nullish()
    .transform((v) => v ?? []);

const place = z.object({ repoKey: z.string(), file: z.string(), line: maybe(z.number()) });
const named = { from: z.string(), to: z.string() };

export const contractDetails = z.object({
  endpoint: z.string(),
  change: maybe(z.string()),
  consumer: maybe(place),
  /** Every call in the consumer's file; `consumer` is the first of them. */
  consumers: many(place),
  producer: maybe(place),
  missingReads: many(
    z.object({
      field: z.string(),
      basis: maybe(z.string()),
      status: maybe(z.string()),
      locations: many(place),
    }),
  ),
  removedFields: many(z.string()),
  typeChanges: many(z.object({ field: z.string(), ...named })),
  possibleRenames: many(z.object(named)),
  findings: many(
    z.object({ status: z.string(), field: z.string(), text: z.string(), locations: many(place) }),
  ),
  candidates: many(z.string()),
  servedMethods: many(z.string()),
  confidence: maybe(z.string()),
});
export type ContractDetails = z.infer<typeof contractDetails>;

export const migrationDetails = z.object({
  file: z.string(),
  operations: many(
    z.object({
      kind: z.string(),
      collection: maybe(z.string()),
      field: maybe(z.string()),
      to: maybe(z.string()),
      line: maybe(z.number()),
    }),
  ),
  findings: z.array(
    z.object({
      rule: z.string(),
      status: z.string(),
      message: z.string(),
      line: maybe(z.number()),
      references: many(place),
    }),
  ),
});
export type MigrationDetails = z.infer<typeof migrationDetails>;

export const schemaDetails = z.object({ model: z.string(), collection: z.string() });

export const environmentDetails = z.object({
  variable: z.string(),
  declaration: z.string(),
  missingIn: many(z.string()),
  references: many(z.object({ file: z.string(), line: maybe(z.number()) })),
});

export const runnerDetails = z.object({
  command: z.string(),
  exitCode: maybe(z.number()),
  total: maybe(z.number()),
  failed: maybe(z.number()),
  failures: many(
    z.object({
      file: maybe(z.string()),
      line: maybe(z.number()),
      name: z.string(),
      message: maybe(z.string()),
    }),
  ),
  logExcerpt: maybe(z.string()),
});
export type RunnerDetails = z.infer<typeof runnerDetails>;

export const previewDetails = z.object({
  deployment: maybe(z.string()),
  routes: many(
    z.object({
      path: z.string(),
      expectStatus: z.number(),
      status: maybe(z.number()),
      missingKeys: many(z.string()),
      error: maybe(z.string()),
    }),
  ),
});

export const securityDetails = z.object({
  findings: z.array(
    z.object({ file: z.string(), line: maybe(z.number()), rule: z.string(), message: z.string() }),
  ),
});
