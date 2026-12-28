import { CATEGORY_LABELS, GITHUB_URL, PROJECTS } from "./site-config.ts";

export type Specimen = {
  slug: string;
  no: string;
  name: string;
  latin: string;
  kind: string;
  license: string;
  language: string;
  tagline: string;
  about: string;
  summary: string;
  habitat: string;
  diet: string;
  temperament: string;
  marks: string;
  handling: string;
  runsOn?: string;
  site?: string;
  comingSoon?: boolean;
  retired?: boolean;
  repo?: string;
  docs?: string;
  alt: string;
};

type Field = Pick<
  Specimen,
  "latin" | "summary" | "habitat" | "diet" | "temperament" | "marks" | "handling" | "alt"
> & { runsOn?: string; docs?: string; repo?: string };

const FIELD: Record<string, Field> = {
  drydock: {
    summary: "See which containers need updates and get alerts when images change.",
    latin: "Balaena siccata",
    habitat: "Home servers, homelab racks, one cupboard",
    diet: "Image tags, registry digests, changelogs",
    temperament: "Notices everything. Will tell you about it.",
    marks: "Glossy sky blue, one eye, and the eye is an X. The X is not a mood.",
    handling:
      "Self-hosted. Point it at what you're running and it flags outdated images, then updates them when you say so. Add a scanner to check for vulnerabilities.",
    runsOn: "Docker on amd64 or arm64",
    alt: "Pixel art of a glossy blue toy whale facing left, with a round white eye marked with an X",
    docs: "https://getdrydock.com/docs",
    repo: `${GITHUB_URL}/drydock`,
  },
  sockguard: {
    summary: "Choose which requests can reach your Docker socket.",
    latin: "Canis custos",
    habitat: "In front of /var/run/docker.sock, wherever that is",
    diet: "Docker API requests. Refuses most of them.",
    temperament: "Says no first. Has never been talked out of it.",
    marks:
      "Brown and orange, white muzzle, studded collar. Looks friendly until you ask for a port.",
    handling:
      "Sits in front of the Docker socket. You list the requests allowed through and everything else is refused.",
    runsOn: "Docker on amd64, arm64 or armv7",
    alt: "Pixel art of a brown toy bulldog facing left with a spiked black collar, a white muzzle and an X for an eye",
    docs: "https://getsockguard.com/docs",
    repo: `${GITHUB_URL}/sockguard`,
  },
  portwing: {
    summary: "Manage remote containers without exposing the Docker daemon.",
    latin: "Columba portalis",
    habitat: "The far side of a firewall",
    diet: "Container commands, relayed one at a time",
    temperament: "Carries the message. Does not open the door.",
    marks: "Grey pigeon, purple and teal neck bands, orange feet, one X for an eye.",
    handling:
      "Runs beside Docker so you can control containers from anywhere, without exposing the daemon.",
    runsOn: "Docker on amd64, arm64 or armv7, or Linux packages (deb, rpm)",
    alt: "Pixel art of a grey pigeon facing left with an orange beak, purple and teal neck bands and an X for an eye",
    docs: "https://portwing.codeswhat.com/docs",
    repo: `${GITHUB_URL}/portwing`,
  },
  "portkey-admin-mcp": {
    summary: "Manage Portkey keys, configs and guardrails from your MCP client.",
    latin: "Clavis administra",
    habitat: "Inside whichever MCP client asks nicely",
    diet: "Configs, keys, guardrails, analytics",
    temperament: "Holds a great many keys. Has lost none.",
    marks: "A hexagon with a chevron in it, over a squiggle. No feathers, no fur.",
    handling:
      "An MCP server for the Portkey admin API. Manage configs, keys, guardrails and analytics from any MCP client.",
    runsOn: "Node.js 24 or newer",
    alt: "Pixel art of a dark tile with a red-to-blue hexagon holding a chevron, above a white squiggle",
    docs: "https://portkey.codeswhat.com/docs",
    repo: `${GITHUB_URL}/portkey-admin-mcp`,
  },
  mouthtype: {
    summary: "Hold a key to dictate on your Mac. Audio stays on your machine.",
    latin: "Os scribens",
    habitat: "The menu bar of a Mac",
    diet: "Audio, only while you're dictating",
    temperament: "Speaks when spoken to.",
    marks: "Red lips, a dark mouth, and a text cursor where you'd expect a tongue.",
    handling: "Local push-to-talk dictation for macOS. Mouth in, text back.",
    runsOn: "Apple silicon Macs, macOS 26 or later",
    alt: "Pixel art of glossy red lips with a dark mouth and a white text cursor, on an orange tile",
    docs: "https://docs.mouthtype.app",
    repo: `${GITHUB_URL}/mouthtype`,
  },
  idlescreen: {
    summary: "Turn your Mac screen into moving ASCII art.",
    latin: "Cathodus somnians",
    habitat: "Any Mac left alone long enough",
    diet: "Idle time, served as procedural patterns",
    temperament: "Dreams in monospace.",
    marks:
      "A silver CRT with glowing green hills fading into orange and blue. Do not adjust your set.",
    handling: "An ASCII art screen saver for macOS, rendered in Metal. Leave the room.",
    runsOn: "Apple silicon Macs, macOS 26",
    alt: "Pixel art of a silver CRT monitor with a glowing green, orange and blue wireframe landscape",
    repo: `${GITHUB_URL}/idlescreen`,
  },
  careerrat: {
    summary: "Track applications and prepare for interviews with your AI CLI.",
    latin: "Rattus laborans",
    habitat: "A terminal window and your own AI CLI",
    diet: "Job listings, resumes, interview notes",
    temperament: "Overqualified. Applying anyway.",
    marks: "Grey rat, blue tie, brown briefcase, both eyes X'd out. Job hunting does that.",
    handling:
      "A chat-first workspace that finds, vets, tailors, tracks and preps roles, using your own AI CLI.",
    runsOn: "Node.js 24.22.1 or newer in 24.x, or 26.12.1 or newer, plus Python 3.11 or newer",
    alt: "Pixel art of a grey cartoon rat in a white shirt and blue tie holding a brown briefcase, with X eyes",
    docs: "https://careerrat.com/docs",
    repo: `${GITHUB_URL}/careerrat`,
  },
  "systema-machinae": {
    summary: "Watch the bots that visit systemamachinae.com turn into creatures on an island.",
    latin: "Machina recensens",
    habitat: "systemamachinae.com, on a small rented VPS",
    diet: "User-agent strings. Names every bot it meets.",
    temperament: "Counts the visitors who aren't people.",
    marks: "A beige server on two feet with smoke coming off one corner. The smoke is normal.",
    handling:
      "A live census of the bots that visit its own site, drawn as creatures on an island. Lab project.",
    alt: "Pixel art of a small beige server tower with two eyes, three rack units and smoke rising from one corner",
  },
  dilated: {
    summary: "Keep your Mac awake for a download, a presentation or a timer.",
    latin: "Oculus apertus",
    habitat: "The menu bar of a Mac that isn't allowed to sleep",
    diet: "Timers, triggers and the odd request from an agent",
    temperament: "Won't blink first.",
    marks: "Two red eyes on a yellow tile, pupils wide open. It's been up a while.",
    handling:
      "A menu bar app that keeps your Mac awake: timed holds, triggers, a CLI for agents, and an opt-in closed-lid mode.",
    runsOn: "Apple silicon Macs, macOS 26 or later",
    alt: "Pixel art of a yellow tile with two wide red-outlined eyes and small square pupils",
    docs: `${GITHUB_URL}/dilated/tree/main/docs`,
    repo: `${GITHUB_URL}/dilated`,
  },
  "conga-crawler": {
    summary: "Recruit a line of heroes and fight through dungeons on your iPhone.",
    latin: "Caterva serpentina",
    habitat: "Dungeons, on an iPhone held upright",
    diet: "New recruits, treasure and crowded corridors",
    temperament: "The longer the queue, the stronger the party.",
    marks: "A silver-helmeted knight beside a skeleton in a red scarf. An unlikely party.",
    handling:
      "Available on the App Store for iPhone. Recruit heroes, build your conga line and keep the party moving through the dungeon.",
    runsOn: "iOS 15 or later",
    alt: "Pixel art of a silver-helmeted knight beside a yellow-eyed skeleton wearing a red scarf",
  },
  claudeline: {
    summary: "See your context, branch and weekly usage while Claude Code works.",
    latin: "Linea bina",
    habitat: "The bottom two lines of Claude Code",
    diet: "Context counts, Git status, rate limits",
    temperament: "Notices when you're going too fast. Has an arrow for it.",
    marks: "Purple, two white X's for eyes, and a small screen where the mouth should be.",
    handling:
      "Compares your weekly usage with an even pace through the 7-day window, and an arrow shows which way it's heading. The installer checks the SHA-256 hash of every file it downloads before it installs anything.",
    runsOn:
      "macOS or Linux, with Bash 3.2 or later, jq and Git. The installer also needs curl and Perl.",
    alt: "Pixel art of a purple tile with two white X eyes above a dark screen showing a segmented bar, four rising steps and an arrow",
    repo: `${GITHUB_URL}/claudeline`,
  },
};

export const SPECIMENS: Specimen[] = PROJECTS.map((p, i) => {
  const [license, language] = p.status.split(" · ");
  return {
    slug: p.slug,
    no: String(i + 1).padStart(2, "0"),
    name: p.name,
    kind: CATEGORY_LABELS[p.category],
    license,
    language,
    tagline: p.tagline,
    about: p.description,
    site: p.href,
    comingSoon: p.comingSoon,
    retired: p.retired,
    ...FIELD[p.slug],
  };
});

export const bySlug = (slug: string) => SPECIMENS.find((s) => s.slug === slug);

/** Where to take a bug or a question about a project. */
export function helpFor(s: Pick<Specimen, "repo" | "retired">) {
  if (!s.repo) return { label: "Email me a bug or a question", href: "mailto:hello@codeswhat.com" };
  if (s.retired) {
    return {
      note: "There won't be any more fixes, but you can still get the last version.",
      label: "Last release on GitHub",
      href: `${s.repo}/releases/latest`,
    };
  }
  return { label: "Report a bug or ask a question on GitHub", href: `${s.repo}/issues` };
}

export const SERVICES = [
  {
    title: "Build a first version",
    body: "Bring an idea and the first person who needs it. We’ll pick one useful workflow and ship it end to end.",
  },
  {
    title: "Work with coding agents",
    body: "We’ll take a real task from your backlog and work through planning, testing and reviewing the changes together.",
  },
  {
    title: "Automate a routine",
    body: "Show me the task you keep repeating. I’ll build a script or internal tool that fits the way your team works.",
  },
];
