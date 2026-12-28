/** The visible product name (#70, D-161). Dependency-free so any layer can import it. */
export const PRODUCT_NAME = "ScopeΣ";

/** ASCII spelling for HTTP headers, file names and other ASCII-only contexts (D-161). */
export const PRODUCT_NAME_ASCII = "ScopeSigma";

/** Two-tone wordmark: "Scope" in text colour, the accent "Σ" in brand-accent (Opus design, D-136). */
export const PRODUCT_WORDMARK = { lead: "Scope", accent: "Σ" } as const;

/** Prefix of user-downloaded file names (backup archive, CSV exports). */
export const PRODUCT_FILE_PREFIX = PRODUCT_NAME_ASCII;

/** Suffix of project export files; import validates the current format and application identifiers. */
export const PROJECT_EXPORT_FILE_SUFFIX = `.${PRODUCT_NAME_ASCII.toLowerCase()}.json`;

/** Escapes a product-name constant for use inside a RegExp source. */
export const escapeRegExpSource = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The repository becomes public at publication (#104/#72). */
export const SOURCE_REPOSITORY_URL = "https://github.com/Ullrich-Labs/ScopeSigma";
