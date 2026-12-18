import {
  extractItemMetadataFromSnapshot,
  type ItemMetadataContext,
  type RawCreatorEntry,
} from "../shared/templateEngine";

interface ZoteroBetterBibTeXRuntime {
  KeyManager?: {
    get?: (itemID: number) => { citationKey?: string; citekey?: string } | null;
    first?: (query: {
      itemID: number;
    }) => { citationKey?: string; citekey?: string } | null;
  };
}

function getSafeItemField(item: Zotero.Item, fieldName: string): string {
  try {
    const value = item.getField(fieldName, false, true);
    if (typeof value === "string") {
      return value.trim();
    }
    if (typeof value === "number" && Number.isFinite(value)) {
      return String(value);
    }
  } catch {
    // Field does not exist on this item type or Zotero schema version
  }
  return "";
}

function resolveCreatorTypeName(creator: _ZoteroTypes.Item.Creator): string {
  const direct = (creator as unknown as { creatorType?: unknown }).creatorType;
  if (typeof direct === "string" && direct.trim()) {
    return direct.trim();
  }
  try {
    if (
      typeof creator.creatorTypeID === "number" &&
      typeof Zotero.CreatorTypes?.getName === "function"
    ) {
      return String(Zotero.CreatorTypes.getName(creator.creatorTypeID) ?? "");
    }
  } catch {
    // Ignore lookup failures
  }
  return "";
}

function resolveBetterBibTeXCitekey(item: Zotero.Item): string {
  // 1. Zotero 8 native Citation Key field
  const nativeCitekey = getSafeItemField(item, "citationKey");
  if (nativeCitekey) {
    return nativeCitekey;
  }

  // 2. Better BibTeX in-memory KeyManager (synchronous when BBT is installed & ready)
  try {
    const bbt = (
      Zotero as unknown as { BetterBibTeX?: ZoteroBetterBibTeXRuntime }
    ).BetterBibTeX;
    if (bbt?.KeyManager && typeof item.id === "number" && item.id > 0) {
      const entry =
        bbt.KeyManager.get?.(item.id) ??
        bbt.KeyManager.first?.({ itemID: item.id }) ??
        null;
      const key = entry?.citationKey || entry?.citekey || "";
      if (typeof key === "string" && key.trim()) {
        return key.trim();
      }
    }
  } catch {
    // Graceful empty fallback if BBT is unavailable or still initializing
  }

  return "";
}

/**
 * Resolves the bibliographic parent `Zotero.Item` for any given item:
 * - Regular bibliographic item -> returns itself.
 * - Child note or child attachment -> returns its parent regular item.
 * - Standalone note or unattached item -> returns `null`.
 */
export function resolveParentBibliographicItem(
  item: Zotero.Item | null | undefined,
): Zotero.Item | null {
  if (!item) {
    return null;
  }
  try {
    if (item.isRegularItem?.()) {
      return item;
    }
    const parentId =
      typeof item.parentID === "number" && item.parentID > 0
        ? item.parentID
        : typeof item.parentItemID === "number" && item.parentItemID > 0
          ? item.parentItemID
          : null;
    if (parentId !== null) {
      const parent = Zotero.Items.get(parentId);
      if (parent && parent.isRegularItem?.()) {
        return parent;
      }
    }
    if (item.parentItem && item.parentItem.isRegularItem?.()) {
      return item.parentItem;
    }
    const parentKey = (item as unknown as { parentKey?: unknown }).parentKey;
    if (
      typeof parentKey === "string" &&
      parentKey.trim() &&
      typeof item.libraryID === "number" &&
      typeof Zotero.Items?.getByLibraryAndKey === "function"
    ) {
      const byKey = Zotero.Items.getByLibraryAndKey(
        item.libraryID,
        parentKey.trim(),
      );
      if (byKey && byKey.isRegularItem?.()) {
        return byKey;
      }
    }
  } catch (err) {
    ztoolkit.log("Failed to resolve parent bibliographic item", err);
  }
  return null;
}

/**
 * Extracts normalized REQ-10 bibliographic metadata from a Zotero library item
 * (or from the parent bibliographic item of a child note / attachment).
 * Returns `null` for standalone notes with no parent bibliographic item.
 */
export function extractZoteroItemMetadata(
  item: Zotero.Item | null | undefined,
): ItemMetadataContext | null {
  const parent = resolveParentBibliographicItem(item);
  if (!parent) {
    return null;
  }

  let creators: RawCreatorEntry[];
  try {
    const rawCreators = parent.getCreators?.() ?? [];
    creators = rawCreators.map((c) => ({
      firstName: typeof c.firstName === "string" ? c.firstName : "",
      lastName: typeof c.lastName === "string" ? c.lastName : "",
      name:
        typeof (c as unknown as { name?: unknown }).name === "string"
          ? ((c as unknown as { name: string }).name ?? "")
          : "",
      fieldMode: typeof c.fieldMode === "number" ? c.fieldMode : undefined,
      creatorType: resolveCreatorTypeName(c),
    }));
  } catch {
    creators = [];
  }

  let tags: string[];
  try {
    tags = (parent.getTags?.() ?? [])
      .map((entry) => (typeof entry?.tag === "string" ? entry.tag : ""))
      .filter(Boolean);
  } catch {
    tags = [];
  }

  const rawDate = getSafeItemField(parent, "date");
  let parsedYear = getSafeItemField(parent, "year");
  if (!parsedYear && rawDate) {
    try {
      const parsed = (
        Zotero.Date as unknown as {
          strToDate?: (str: string) => { year?: string | number };
        }
      )?.strToDate?.(rawDate);
      if (parsed?.year !== undefined && parsed?.year !== null) {
        parsedYear = String(parsed.year);
      }
    } catch {
      // Pure regex fallback inside `extractItemMetadataFromSnapshot` handles it
    }
  }

  return extractItemMetadataFromSnapshot({
    key: typeof parent.key === "string" ? parent.key : "",
    title: getSafeItemField(parent, "title"),
    shortTitle: getSafeItemField(parent, "shortTitle"),
    creators,
    date: rawDate,
    year: parsedYear,
    publicationTitle: getSafeItemField(parent, "publicationTitle"),
    proceedingsTitle: getSafeItemField(parent, "proceedingsTitle"),
    bookTitle: getSafeItemField(parent, "bookTitle"),
    websiteTitle: getSafeItemField(parent, "websiteTitle"),
    blogTitle: getSafeItemField(parent, "blogTitle"),
    encyclopediaTitle: getSafeItemField(parent, "encyclopediaTitle"),
    dictionaryTitle: getSafeItemField(parent, "dictionaryTitle"),
    seriesTitle: getSafeItemField(parent, "seriesTitle"),
    conferenceName: getSafeItemField(parent, "conferenceName"),
    meetingName: getSafeItemField(parent, "meetingName"),
    university: getSafeItemField(parent, "university"),
    repository: getSafeItemField(parent, "repository"),
    doi: getSafeItemField(parent, "DOI"),
    url: getSafeItemField(parent, "url"),
    abstractNote: getSafeItemField(parent, "abstractNote"),
    extra: getSafeItemField(parent, "extra"),
    tags,
    citationKey: resolveBetterBibTeXCitekey(parent),
  });
}
