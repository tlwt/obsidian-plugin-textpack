export type ArchiveFormat = "textpack" | "textbundle";

export interface TextPackSettings {
  /** What "Archive to …" creates: .textpack (zip, archive view) or .textbundle (folder in the vault) */
  archiveFormat: ArchiveFormat;
  /** New .textpack archives are brought into the TextBundle standard layout (text.md + assets/) right away */
  standardizeNewArchives: boolean;
  deleteOriginalAfterArchive: boolean;
  deleteArchiveAfterRestore: boolean;
  includeAttachments: boolean;
  maxIndexContentLength: number;
  createIndexFile: boolean;
  useArchiveFolder: boolean;
  archiveFolderPath: string;
}

export const DEFAULT_SETTINGS: TextPackSettings = {
  archiveFormat: "textpack",
  standardizeNewArchives: true,
  deleteOriginalAfterArchive: false,
  deleteArchiveAfterRestore: false,
  includeAttachments: true,
  maxIndexContentLength: 50000,
  createIndexFile: false,
  useArchiveFolder: false,
  archiveFolderPath: "_Archive",
};

export interface ArchiveMetadata {
  archive: string;
  archivePath: string;
  created: string;
  files: number;
  sourceFolder: string;
}

export interface FileEntry {
  path: string;
  isMarkdown: boolean;
  isPdf?: boolean;
  content?: string;
}

export const VIEW_TYPE_TEXTPACK = "textpack-view";
export const TEXTPACK_EXTENSION = "textpack";
export const INDEX_SUFFIX = ".textpack.index.md";
