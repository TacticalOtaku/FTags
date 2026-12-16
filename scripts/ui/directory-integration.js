import { MAX_VISIBLE_TAGS, SUPPORTED_DOCUMENT_TYPES } from "../constants.js";
import { notifyError } from "./notifications.js";

const ENTRY_ROW_SELECTOR =
  ".directory-item.entry[data-entry-id], .directory-item.document[data-entry-id], .directory-item.document[data-document-id]";
const FOLDER_ROW_SELECTOR = ".directory-item.folder[data-folder-id]";
const DIRECTORY_LIST_SELECTOR = ".directory-list";
const MENU_MARKER = Symbol("ftags-menu-entry");

export function partitionVisibleTags(tags, maxVisible = MAX_VISIBLE_TAGS) {
  const list = Array.isArray(tags) ? tags : [];
  return {
    visible: list.slice(0, maxVisible),
    hidden: list.slice(maxVisible),
  };
}

export function buildColorSegments(tags) {
  const segment = 100 / tags.length;
  const stops = tags.flatMap((tag, index) => {
    const start = (index * segment).toFixed(2);
    const end = ((index + 1) * segment).toFixed(2);
    return [`${tag.color} ${start}%`, `${tag.color} ${end}%`];
  });
  return `linear-gradient(to right, ${stops.join(", ")})`;
}

/**
 * Unifies sidebar/compendium directory enhancements (tag markers, toolbar actions) and
 * context menu registration around shared row/folder resolution and `TagWorkspace`.
 */
export function createDirectoryIntegration({
  workspace,
  openSpotlight,
  openTagAssignment,
  openTagManager,
} = {}) {
  if (!workspace) throw new Error("DirectoryIntegration requires a workspace");

  function registerHooks() {
    Hooks.on("renderDocumentDirectory", (application, element, _context, options) => {
      void enhanceDirectory(application, element, options).catch((error) => notifyError(error));
    });
    Hooks.on("renderCompendiumDirectory", (application, element) => {
      void enhanceCompendiumDirectory(application, element).catch((error) => notifyError(error));
    });

    const entryHookNames = new Set(
      SUPPORTED_DOCUMENT_TYPES.map((documentName) => `get${documentName}ContextOptions`),
    );
    for (const hookName of entryHookNames) Hooks.on(hookName, addDocumentMenuEntry);
    Hooks.on("getFolderContextOptions", addFolderMenuEntry);
  }

  async function enhanceDirectory(application, element, options = {}) {
    const root = asElement(element);
    if (!workspace.isGM() || !root) return;
    const documentName = resolveDocumentName(application);
    if (!SUPPORTED_DOCUMENT_TYPES.includes(documentName)) return;

    const parts = Array.isArray(options?.parts) ? options.parts : null;
    if (parts && !parts.includes("directory")) {
      if (!root.querySelector(".ftags-directory-toolbar")) injectToolbar(root, application);
      return;
    }

    if (typeof application?.collection?.getIndex === "function") {
      await workspace.ensurePackIndexed(application.collection);
    }

    const tagsById = new Map(workspace.listTags().map((tag) => [tag.id, tag]));
    removeDirectToolbar(root);
    const rows = collectRows(root, application, documentName);
    for (const record of rows) injectRowTags(record, tagsById, documentName);
    injectToolbar(root, application);
  }

  async function enhanceCompendiumDirectory(application, element) {
    const root = asElement(element);
    if (!workspace.isGM() || !root) return;
    removeDirectToolbar(root);
    injectToolbar(root, application);
  }

  function syncRenderedDirectories({ allDirectories = false, directoryTargets = [] } = {}) {
    if (!workspace.isGM()) return;
    const apps = workspace.getRenderedDirectoryApps();
    if (!apps.length) return;
    const tagsById = new Map(workspace.listTags().map((tag) => [tag.id, tag]));

    for (const application of apps) {
      const root = asElement(application?.element);
      const documentName = resolveDocumentName(application);
      if (!root || !SUPPORTED_DOCUMENT_TYPES.includes(documentName)) continue;

      const packId = application?.collection?.collection ?? null;
      if (allDirectories || directoryTargets.some((target) => target.wholePack && target.pack === packId)) {
        const rows = collectRows(root, application, documentName);
        for (const record of rows) injectRowTags(record, tagsById, documentName);
        continue;
      }

      const matchingTargets = directoryTargets.filter((target) => {
        if (target.pack !== packId) return false;
        if (target.isFolder) return target.folderType === documentName;
        return target.documentName === documentName;
      });
      for (const target of matchingTargets) {
        const record = findRowRecord(root, application, documentName, target);
        if (record) injectRowTags(record, tagsById, documentName);
      }
    }
  }

  function addDocumentMenuEntry(application, menuItems) {
    const documentName = resolveDocumentName(application);
    if (!SUPPORTED_DOCUMENT_TYPES.includes(documentName) || hasFTagsEntry(menuItems)) return;
    const isVisible = (target) => workspace.isGM() && Boolean(resolveEntryReference(application, target));
    const open = async (_event, target) => {
      const targetDoc = await loadEntryDocument(application, target);
      if (targetDoc) return openTagAssignment?.(targetDoc, application);
    };
    pushMenuEntry(menuItems, isVisible, open);
  }

  function addFolderMenuEntry(application, menuItems) {
    const documentName = resolveDocumentName(application);
    if (!SUPPORTED_DOCUMENT_TYPES.includes(documentName) || hasFTagsEntry(menuItems)) return;
    const isVisible = (target) =>
      workspace.isGM() && Boolean(resolveFolder(application, documentName, target));
    const open = (_event, target) => {
      const folder = resolveFolder(application, documentName, target);
      if (folder) return openTagAssignment?.(folder, application);
    };
    pushMenuEntry(menuItems, isVisible, open);
  }

  function pushMenuEntry(menuItems, isVisible, open) {
    const entry = {
      label: workspace.localize("FTAGS.Context.Assign"),
      icon: '<i class="fa-solid fa-tags" aria-hidden="true"></i>',
      visible: isVisible,
      onClick: open,
    };
    entry[MENU_MARKER] = true;
    menuItems.push(entry);
  }

  function findRowRecord(root, application, documentName, target) {
    const collection = application?.collection;
    const escapedId = escapeSelectorValue(target.id);
    if (target.isFolder) {
      const row = root.querySelector(`.directory-item.folder[data-folder-id="${escapedId}"]`);
      if (!row) return null;
      const folder = workspace.resolveFolder(target.id, {
        preferredCollection: collection,
        documentName,
      });
      if (!folder || (folder.type && folder.type !== documentName)) return null;
      return { row, document: folder, isFolder: true };
    }
    const row = root.querySelector(
      `.directory-item[data-entry-id="${escapedId}"], .directory-item[data-document-id="${escapedId}"]`,
    );
    if (!row || row.classList?.contains("folder")) return null;
    const doc = collection?.get?.(target.id) ?? collection?.index?.get?.(target.id);
    return doc ? { row, document: doc, isFolder: false } : null;
  }

  function collectRows(root, application, documentName) {
    const records = [];
    const seen = new Set();
    const collection = application?.collection;

    for (const row of root.querySelectorAll(ENTRY_ROW_SELECTOR)) {
      if (seen.has(row) || row.classList?.contains("folder")) continue;
      const id = row.dataset?.entryId ?? row.dataset?.documentId;
      if (!id) continue;
      const targetDoc = collection?.get?.(id) ?? collection?.index?.get?.(id);
      if (!targetDoc) continue;
      seen.add(row);
      records.push({ row, document: targetDoc, isFolder: false });
    }
    for (const row of root.querySelectorAll(FOLDER_ROW_SELECTOR)) {
      if (seen.has(row)) continue;
      const folderId = row.dataset?.folderId;
      if (!folderId) continue;
      const folder = workspace.resolveFolder(folderId, {
        preferredCollection: collection,
        documentName,
      });
      if (!folder || (folder.type && folder.type !== documentName)) continue;
      seen.add(row);
      records.push({ row, document: folder, isFolder: true });
    }
    return records;
  }

  function injectRowTags(record, tagsById, documentName) {
    if (record.isFolder && record.document.type !== documentName) return;
    const nameElement = resolveRowNameElement(record);
    removeDirectRowTags(record.row, nameElement?.parentElement);

    const assignedTags = workspace.getAssignedTags(record.document, tagsById);
    const { visible, hidden } = partitionVisibleTags(assignedTags, MAX_VISIBLE_TAGS);
    if (!visible.length && !hidden.length) return;

    const dom = record.row.ownerDocument ?? globalThis.document;
    const container = dom.createElement("span");
    container.className = "ftags-row-tags";
    container.dataset.ftagsFor = record.document.id ?? record.document._id;
    const names = [...visible, ...hidden].map((tag) => tag.name).join(", ");
    const fullListLabel = workspace.format("FTAGS.Filter.FullList", { names });
    container.title = fullListLabel;

    for (const tag of visible) {
      container.append(
        createInteractiveStrip(dom, tag, (event) => {
          event.preventDefault();
          event.stopPropagation();
          openSpotlight?.({ includeTagId: tag.id });
        }),
      );
    }

    if (hidden.length) {
      const overflow = dom.createElement("span");
      overflow.className = "ftags-tag-strip ftags-tag-strip--overflow";
      overflow.style.setProperty("--ftags-strip-background", buildColorSegments(hidden));
      overflow.title = fullListLabel;
      overflow.setAttribute("role", "img");
      overflow.setAttribute("aria-label", fullListLabel);
      container.append(overflow);
    }

    if (nameElement?.parentElement) nameElement.insertAdjacentElement("afterend", container);
    else record.row.append(container);
  }

  function injectToolbar(root, application) {
    const dom = root.ownerDocument ?? globalThis.document;
    const toolbar = dom.createElement("div");
    toolbar.className = "ftags-directory-toolbar";

    const searchLabel = workspace.localize("FTAGS.Filter.Search");
    const searchButton = dom.createElement("button");
    searchButton.type = "button";
    searchButton.className = "icon ftags-directory-toolbar__search";
    searchButton.setAttribute("aria-label", searchLabel);
    searchButton.dataset.tooltip = searchLabel;
    searchButton.innerHTML = '<i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i>';
    searchButton.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      openSpotlight?.();
    });
    toolbar.append(searchButton);

    const manageLabel = workspace.localize("FTAGS.Filter.Manage");
    const manageButton = dom.createElement("button");
    manageButton.type = "button";
    manageButton.className = "icon ftags-directory-toolbar__manage";
    manageButton.setAttribute("aria-label", manageLabel);
    manageButton.dataset.tooltip = manageLabel;
    manageButton.innerHTML = '<i class="fa-solid fa-tags" aria-hidden="true"></i>';
    manageButton.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      openTagManager?.(application);
    });
    toolbar.append(manageButton);

    const anchor = resolveToolbarAnchor(root);
    if (anchor?.parentElement) anchor.parentElement.insertBefore(toolbar, anchor);
    else root.prepend(toolbar);
  }

  function createInteractiveStrip(dom, tag, onClick) {
    const button = dom.createElement("button");
    button.type = "button";
    button.className = "ftags-tag-strip";
    button.title = tag.name;
    button.dataset.tagId = tag.id;
    button.dataset.ftagsShape = tag.shape;
    button.setAttribute("aria-label", workspace.format("FTAGS.Filter.OpenTag", { name: tag.name }));
    button.style.setProperty("--ftags-strip-background", tag.color);
    button.addEventListener("click", onClick);
    return button;
  }

  function resolveFolder(application, documentName, target) {
    const element = asElement(target);
    const row = element?.closest?.("[data-folder-id]") ?? element;
    const folderId = row?.dataset?.folderId;
    if (!folderId) return null;
    return workspace.resolveFolder(folderId, {
      preferredCollection: application?.collection,
      documentName,
    });
  }

  return {
    registerHooks,
    enhanceDirectory,
    enhanceCompendiumDirectory,
    syncRenderedDirectories,
  };
}

function resolveRowNameElement(record) {
  if (record.isFolder) {
    let header = null;
    for (const child of record.row.children ?? []) {
      if (child.classList?.contains("folder-header")) {
        header = child;
        break;
      }
    }
    header ??= record.row.querySelector(".folder-header");
    return header?.querySelector(".folder-name") ?? null;
  }
  return record.row.querySelector(".entry-name");
}

function removeDirectRowTags(row, parentElement) {
  for (const host of new Set([row, parentElement].filter(Boolean))) {
    for (const child of [...(host.children ?? [])]) {
      if (child.classList?.contains("ftags-row-tags")) child.remove();
    }
  }
}

function removeDirectToolbar(root) {
  for (const toolbar of root.querySelectorAll(".ftags-directory-toolbar")) toolbar.remove();
}

function escapeSelectorValue(value) {
  const str = String(value ?? "");
  return globalThis.CSS?.escape ? globalThis.CSS.escape(str) : str.replace(/[^A-Za-z0-9_-]/g, "\\$&");
}

function resolveDocumentName(application) {
  return (
    application?.documentName ?? application?.collection?.documentName ?? application?.metadata?.type ?? null
  );
}

/**
 * Pick the element the toolbar should sit in front of. Compendium windows lay the directory
 * list out absolutely inside a positioned wrapper, so a sibling toolbar would be painted over
 * and become unclickable; anchor on the wrapper in that case.
 */
function resolveToolbarAnchor(root) {
  const list = root.querySelector(DIRECTORY_LIST_SELECTOR);
  if (!list) return null;
  let anchor = list;
  while (anchor?.parentElement && anchor.parentElement !== root) {
    if (globalThis.getComputedStyle?.(anchor)?.position !== "absolute") break;
    anchor = anchor.parentElement;
  }
  return anchor;
}

function resolveEntryReference(application, target) {
  const collection = application?.collection;
  const id = rowId(target);
  if (!id || !collection) return null;
  return collection.get?.(id) ?? collection.index?.get?.(id) ?? null;
}

async function loadEntryDocument(application, target) {
  const collection = application?.collection;
  const id = rowId(target);
  if (!id || !collection) return null;
  const cached = collection.get?.(id);
  if (cached) return cached;
  if (typeof collection.getDocument === "function") return collection.getDocument(id);
  return null;
}

function rowId(target) {
  const element = asElement(target);
  const row = element?.closest?.("[data-entry-id], [data-document-id]") ?? element;
  return row?.dataset?.entryId ?? row?.dataset?.documentId ?? null;
}

function hasFTagsEntry(menuItems) {
  return Array.isArray(menuItems) && menuItems.some((entry) => entry[MENU_MARKER]);
}

function asElement(value) {
  return value?.nodeType === 1 ? value : null;
}
