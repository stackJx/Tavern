/** Known browser/bundler import failures, not arbitrary exceptions containing the word "module". */
export function isModuleLoadError(message: string) {
  return /Importing a module script failed\.?|Failed to fetch dynamically imported module|error loading dynamically imported module|Loading chunk [\w-]+ failed|Unable to preload CSS for/i.test(message);
}
