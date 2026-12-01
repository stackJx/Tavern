const open = '<tavern_state>';

export function stripStateBlock(content: string) {
  const clean = content.replace(
    /(?:```(?:json|xml|text)?[ \t]*\r?\n[ \t]*)?<tavern_state>[\s\S]*?(?:<\/tavern_state>(?:[ \t]*\r?\n[ \t]*```)?|$)/gi,
    '',
  );
  const start = clean.lastIndexOf('<');
  if (start !== -1 && open.startsWith(clean.slice(start).toLowerCase())) {
    return clean.slice(0, start).replace(/```(?:json|xml|text)?\s*$/i, '').trimEnd();
  }
  return clean === content ? content : clean.trimEnd();
}
