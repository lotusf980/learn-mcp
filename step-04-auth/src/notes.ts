import { z } from "zod";

export const NOTE_CATEGORIES = [
  "sales",
  "follow_up",
  "pricing",
  "support",
  "general",
] as const;

export const noteCategorySchema = z.enum(NOTE_CATEGORIES);

export const noteIdSchema = z
  .string()
  .trim()
  .min(1, "Note ID must not be empty.")
  .max(64, "Note ID must be 64 characters or fewer.")
  .regex(
    /^[a-zA-Z0-9_-]+$/,
    "Note ID may only contain letters, numbers, hyphens, and underscores.",
  );

export const noteSummarySchema = z.object({
  id: z.string(),
  title: z.string(),
  category: noteCategorySchema,
  accountName: z.string().nullable(),
  createdAt: z.string(),
});

export const noteSchema = noteSummarySchema.extend({
  body: z.string(),
});

export type NoteCategory = z.infer<typeof noteCategorySchema>;
export type NoteSummary = z.infer<typeof noteSummarySchema>;
export type Note = z.infer<typeof noteSchema>;

export interface NoteOwnerScope {
  orgId: string;
  userId: string;
}

const CATEGORY_CURSOR_PREFIX = "offset:";

interface StoredNoteMetadata {
  title: string;
  category: NoteCategory;
  accountName: string | null;
  createdAt: string;
}

/**
 * Every note key is scoped to the authenticated company and user from the
 * verified OAuth token so cross-user and cross-company access is impossible
 * even if another caller knows a note ID.
 */
export function notePrefix(owner: NoteOwnerScope): string {
  return `org:${owner.orgId}:user:${owner.userId}:note:`;
}

export function noteKey(owner: NoteOwnerScope, id: string): string {
  return `${notePrefix(owner)}${id}`;
}

function idFromKey(owner: NoteOwnerScope, keyName: string): string {
  const prefix = notePrefix(owner);
  return keyName.startsWith(prefix) ? keyName.slice(prefix.length) : keyName;
}

function parseNoteMetadata(
  id: string,
  metadata: unknown,
): NoteSummary | undefined {
  const parsed = noteSummarySchema.safeParse({
    id,
    ...(typeof metadata === "object" && metadata !== null ? metadata : {}),
  });
  return parsed.success ? parsed.data : undefined;
}

export async function createNoteInKv(
  kv: KVNamespace,
  owner: NoteOwnerScope,
  input: {
    title: string;
    body: string;
    category: NoteCategory;
    accountName?: string;
  },
): Promise<Note> {
  const id = `note_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
  const createdAt = new Date().toISOString();
  const accountName = input.accountName ?? null;

  const note: Note = {
    id,
    title: input.title,
    body: input.body,
    category: input.category,
    accountName,
    createdAt,
  };

  const metadata: StoredNoteMetadata = {
    title: note.title,
    category: note.category,
    accountName: note.accountName,
    createdAt: note.createdAt,
  };

  await kv.put(noteKey(owner, id), JSON.stringify(note), { metadata });
  return note;
}

export async function getNoteFromKv(
  kv: KVNamespace,
  owner: NoteOwnerScope,
  id: string,
): Promise<Note | null> {
  const raw = await kv.get(noteKey(owner, id));
  if (raw === null) {
    return null;
  }

  const parsed = noteSchema.safeParse(JSON.parse(raw));
  return parsed.success ? parsed.data : null;
}

export async function deleteNoteFromKv(
  kv: KVNamespace,
  owner: NoteOwnerScope,
  id: string,
): Promise<Note | null> {
  const existing = await getNoteFromKv(kv, owner, id);
  if (!existing) {
    return null;
  }

  await kv.delete(noteKey(owner, id));
  return existing;
}

export async function listAllNoteSummariesFromKv(
  kv: KVNamespace,
  owner: NoteOwnerScope,
): Promise<NoteSummary[]> {
  const prefix = notePrefix(owner);
  const summaries: NoteSummary[] = [];
  let kvCursor: string | undefined;
  let pagesScanned = 0;

  while (pagesScanned < 10) {
    pagesScanned += 1;
    const page = await kv.list<StoredNoteMetadata>({
      prefix,
      limit: 1000,
      cursor: kvCursor,
    });

    for (const key of page.keys) {
      const id = idFromKey(owner, key.name);
      const summary =
        parseNoteMetadata(id, key.metadata) ??
        (await getNoteFromKv(kv, owner, id).then((full) =>
          full
            ? {
                id: full.id,
                title: full.title,
                category: full.category,
                accountName: full.accountName,
                createdAt: full.createdAt,
              }
            : undefined,
        ));
      if (summary) {
        summaries.push(summary);
      }
    }

    if (page.list_complete) {
      break;
    }
    kvCursor = page.cursor;
  }

  return summaries;
}

export async function listNotesFromKv(
  kv: KVNamespace,
  owner: NoteOwnerScope,
  options: {
    category?: NoteCategory;
    limit: number;
    cursor?: string;
  },
): Promise<{
  notes: NoteSummary[];
  nextCursor: string | null;
  hasMore: boolean;
}> {
  const prefix = notePrefix(owner);

  if (!options.category) {
    const page = await kv.list<StoredNoteMetadata>({
      prefix,
      limit: options.limit,
      cursor: options.cursor,
    });

    const notes: NoteSummary[] = [];
    for (const key of page.keys) {
      const id = idFromKey(owner, key.name);
      const summary =
        parseNoteMetadata(id, key.metadata) ??
        (await getNoteFromKv(kv, owner, id).then((full) =>
          full
            ? {
                id: full.id,
                title: full.title,
                category: full.category,
                accountName: full.accountName,
                createdAt: full.createdAt,
              }
            : undefined,
        ));
      if (summary) {
        notes.push(summary);
      }
    }

    const hasMore = !page.list_complete;
    return {
      notes,
      nextCursor: hasMore ? page.cursor : null,
      hasMore,
    };
  }

  const offset =
    options.cursor && options.cursor.startsWith(CATEGORY_CURSOR_PREFIX)
      ? Math.max(
          0,
          Number.parseInt(
            options.cursor.slice(CATEGORY_CURSOR_PREFIX.length),
            10,
          ) || 0,
        )
      : 0;

  const allSummaries = await listAllNoteSummariesFromKv(kv, owner);
  const matched = allSummaries.filter(
    (summary) => summary.category === options.category,
  );

  const slice = matched.slice(offset, offset + options.limit);
  const nextOffset = offset + slice.length;
  const hasMore = nextOffset < matched.length;

  return {
    notes: slice,
    nextCursor: hasMore ? `${CATEGORY_CURSOR_PREFIX}${nextOffset}` : null,
    hasMore,
  };
}
