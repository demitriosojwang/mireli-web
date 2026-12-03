/**
 * A minimal in-memory journal table for unit tests that drive money paths
 * through a fake Prisma transaction. It implements exactly the two calls
 * `postJournal` makes, including idempotency on `sourceKey`.
 */
export function ledgerTxFixture() {
  const journals = new Map<string, { id: string; reference: string }>();
  let counter = 0;
  return {
    journalEntry: {
      findUnique: async ({ where }: { where: { sourceKey: string } }) => journals.get(where.sourceKey) ?? null,
      create: async ({ data }: { data: { sourceKey: string } }) => {
        counter += 1;
        const record = { id: `journal-${counter}`, reference: `JRN-TEST-${counter}` };
        journals.set(data.sourceKey, record);
        return record;
      },
    },
    /** Kept for callers that inspect what was posted. */
    __journals: journals,
  };
}
