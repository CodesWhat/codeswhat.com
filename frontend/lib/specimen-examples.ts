export type SpecimenExample = {
  excerpt: string;
  sourceUrl: string;
  /** The README's install command, shown as code above the excerpt. */
  install?: string;
  /** Set where the README wrote prose, so the page renders it. Without it, the excerpt is code. */
  format?: "steps" | "paragraph";
};

export const SPECIMEN_EXAMPLES: Partial<Record<string, SpecimenExample>> = {
  sockguard: {
    excerpt:
      'rules:\n  - match: { method: GET, path: "/_ping" }\n    action: allow\n  - match: { method: GET, path: "/containers/json" }\n    action: allow',
    sourceUrl:
      "https://github.com/CodesWhat/sockguard/blob/3bb9f9c9f4aa31681ff873864604a2f9a04daa38/README.md#L366-L370",
  },
  drydock: {
    excerpt:
      '    environment:\n      - DD_WATCHER_LOCAL_HOST=socket-proxy\n      - DD_WATCHER_LOCAL_PORT=2375\n      - DD_AUTH_BASIC_ADMIN_USER=admin\n      - "DD_AUTH_BASIC_ADMIN_HASH=<paste-argon2id-hash>"',
    sourceUrl:
      "https://github.com/CodesWhat/drydock/blob/c98208d091e3abf58400f1bfd306240c2501a633/README.md#L101-L105",
  },
  portwing: {
    excerpt:
      "# Download the hardened compose file and its sockguard policy\ncurl -fsSLO https://raw.githubusercontent.com/CodesWhat/portwing/main/examples/docker-compose.with-sockguard.yml\ncurl -fsSLO https://raw.githubusercontent.com/CodesWhat/portwing/main/examples/sockguard.yaml",
    sourceUrl:
      "https://github.com/CodesWhat/portwing/blob/a4707a79138f3842c2a73186e0608ca9ccda9a77/README.md#L112-L114",
  },
  "portkey-admin-mcp": {
    excerpt:
      "PORTKEY_API_KEY=your_key \\\nPORTKEY_TOOL_DOMAINS=prompts,analytics \\\nnpx -y portkey-admin-mcp",
    sourceUrl:
      "https://github.com/CodesWhat/portkey-admin-mcp/blob/a714ec4e2286fe38421d05e51c4af40220051ef7/README.md#L118-L120",
  },
  mouthtype: {
    format: "steps",
    excerpt:
      "1. Download the signed, notarized DMG from [mouthtype.app/download](https://mouthtype.app/download).\n2. Open the DMG, drag Mouthtype to Applications and open it.\n3. Grant Microphone and Accessibility access when prompted. You can go on without Accessibility, and then Mouthtype normally copies your dictation for you to paste with ⌘V. Wait for the speech model and speech detector to finish downloading. Setup shows the progress. You can try a test take in Setup without saving or pasting anything.\n4. Click an ordinary text field, hold **Fn**, speak, then release. Without Accessibility, use the key you picked in Setup (with ⌘, ⌥ or ⌃, or a function key), then press ⌘V.",
    sourceUrl:
      "https://github.com/CodesWhat/mouthtype/blob/af87b712f66dff28a53b0973e0aedc0b1a491eb6/README.md#L93-L96",
  },
  idlescreen: {
    install: "brew install --cask codeswhat/tap/idlescreen",
    format: "paragraph",
    excerpt:
      "Open IdleScreen and click **Finish Mac Setup** in the gallery. In **General**,\nclick **Finish Mac Setup** again to open the guided setup. Click\n**Register IdleScreen**, then **Open Screen Saver settings** and select\nIdleScreen in System Settings under Wallpaper and Screen Saver. Camera setup is optional.\nGatekeeper and System Integrity Protection stay enabled.",
    sourceUrl:
      "https://github.com/CodesWhat/idlescreen/blob/b1e0638898222e01577cd6e2adc80455258d8049/README.md#L62-L69",
  },
  careerrat: {
    excerpt:
      "careerrat next          # show the next useful agent-led workflow\ncareerrat doctor        # verify setup, data, skills, and runtime health\ncareerrat update        # update an npm installation without touching user data\ncareerrat tracker       # write a recovery snapshot and summary",
    sourceUrl:
      "https://github.com/CodesWhat/careerrat/blob/76c8ee88dcb9a5ac27ea453a374411d37aab8306/README.md#L517-L520",
  },
  dilated: {
    format: "steps",
    excerpt:
      "1. Download the signed, notarized DMG from [dilated.app](https://dilated.app/download/file).\n2. Open the DMG, drag Dilated to Applications and open it.\n3. Click Dilated in the menu bar, open **Keep awake for** and select a duration.",
    sourceUrl:
      "https://github.com/CodesWhat/dilated/blob/57de10a7c81df9935d17c9b1d56d91d9edeab06f/README.md#L59-L61",
  },
  claudeline: {
    install:
      "curl -fsSL https://raw.githubusercontent.com/CodesWhat/claudeline/main/install.sh | bash",
    excerpt:
      "💭 ███░░░░░░░  ·  claudeline/main  ·  Claude Opus 5.5  ·  🧠high\n    120K/400K  ·  ♨️→  ·  💥▃  ·  ⏱️ 45m",
    sourceUrl:
      "https://github.com/CodesWhat/claudeline/blob/608b8e662189326e10effe3ad216e95ab1ea2354/README.md#L30-L53",
  },
};
