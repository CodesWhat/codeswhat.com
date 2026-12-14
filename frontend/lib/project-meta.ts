export const TITLE_MAX = 60;
export const DESCRIPTION_MIN = 110;
export const DESCRIPTION_MAX = 160;

type ProjectMetaInput = {
  name: string;
  tagline: string;
  about: string;
  kind: string;
  license: string;
  language: string;
  comingSoon?: boolean;
  retired?: boolean;
};

export function projectTitle(p: Pick<ProjectMetaInput, "name" | "tagline">, siteName: string) {
  const bare = `${p.name}: ${p.tagline}`;
  const full = `${bare} | ${siteName}`;
  return full.length > TITLE_MAX ? bare : full;
}

/** "Server tool" reads as "server tool" mid-sentence; "macOS app" keeps its casing. */
function midSentence(kind: string) {
  return /^[A-Z][a-z]/.test(kind) ? kind[0].toLowerCase() + kind.slice(1) : kind;
}

export function projectDescription(p: ProjectMetaInput) {
  if (p.comingSoon) return `${p.about} Coming soon.`;
  if (p.retired) return `${p.about} No longer updated.`;
  if (p.license === "All rights reserved") return `${p.about} ${p.license}.`;
  // Each form ends in a complete sentence about the project, so the licence never
  // reads as the subject of "written in".
  const plain = `${p.about} It's open source under ${p.license} and written in ${p.language}.`;
  const long = `${p.about} It's an open-source ${midSentence(p.kind)} under ${p.license}, written in ${p.language}.`;
  const medium = `${p.about} Written in ${p.language}, licensed under ${p.license}.`;
  const short = `${p.about} Licensed under ${p.license}.`;
  if (plain.length < DESCRIPTION_MIN) return long;
  if (plain.length <= DESCRIPTION_MAX) return plain;
  // Keep the language whenever it still fits; drop it only as a last resort.
  return medium.length <= DESCRIPTION_MAX ? medium : short;
}
