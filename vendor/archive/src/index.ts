// Pure tar-stream-to-Tree reader for author-source harnesses
export {
  readArchive,
  validateFetchTreeOptions,
  UpstreamError,
  ValidationError,
  isDefaultFormatFile,
  isArchive,
  isKnownBinaryExtension,
  resolveLinkTarget,
  resolveLinkChain,
} from './reader';

export type { FetchTreeOptions, FetchTreeResult, FilePredicate, LinkRecord } from './reader';

export {
  MAX_RAW_BYTES,
  MAX_DECOMPRESSED_BYTES,
  MAX_ENTRIES,
  MAX_PAX_HEADER_BYTES,
  MAX_FILE_SIZE,
  MAX_LICENSE_FILE_SIZE,
  MAX_KEPT_FILES,
  IMPORT_MAX_KEPT_FILES,
  MAX_TOTAL_KEPT_BYTES,
  MAX_LINK_CHAIN,
  MAX_LINK_FILE_PAIRS,
  TIMEOUT_BUDGET_MS,
  IDLE_TIMEOUT_MS,
  FORBIDDEN_PATH_CHARS,
} from './constants';
