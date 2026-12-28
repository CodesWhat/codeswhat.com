type Screenshot = {
  original?: { src: string; width: number };
  height: number;
  alt: string;
  /** Too wide and short to read on a phone, where the page's text excerpt says the same. */
  wideOnly?: boolean;
};

/** Each one is an image its project already publishes, prepared for this site. See public/shots. */
export const SCREENSHOTS: Partial<Record<string, Screenshot>> = {
  drydock: {
    height: 942,
    alt: "Drydock's dashboard, with 15 containers, five updates waiting and a security overview",
  },
  mouthtype: {
    height: 1102,
    alt: "Mouthtype's home window, listing the day's dictated text and the app each piece went to",
  },
  idlescreen: {
    height: 1000,
    alt: "The IdleScreen screen saver, with green text characters swirling on black",
  },
  careerrat: {
    height: 1031,
    alt: "CareerRat in a terminal, with saved jobs and fit scores on the left and a chat with the agent on the right",
  },
  dilated: {
    original: { src: "/shots/dilated-c7510316.png", width: 1800 },
    height: 1240,
    alt: "Dilated Overview showing that Dilated is idle and automation is paused",
  },
  claudeline: {
    original: { src: "/shots/claudeline-13704cd3.png", width: 1460 },
    height: 116,
    wideOnly: true,
    alt: "claudeline in a terminal, with context, repo, model and thinking effort on line 1 and context size, weekly pace, 5-hour usage and session time on line 2",
  },
};
