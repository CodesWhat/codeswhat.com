type Screenshot = {
  /** Size of the 1600px-wide file. There's an 800px one beside it. */
  height: number;
  alt: string;
};

/** Each one is an image its project already publishes, resized for this site. See public/shots. */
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
    alt: "The idlescreen screen saver, with green text characters swirling on black",
  },
  careerrat: {
    height: 1031,
    alt: "CareerRat in a terminal, with saved jobs and fit scores on the left and a chat with the agent on the right",
  },
  dilated: {
    height: 1102,
    alt: "Dilated's overview window, showing that the Mac is sleeping normally and automation is paused",
  },
};
