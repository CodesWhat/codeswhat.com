"use client";

import { useEffect, useRef, useState } from "react";
import { capture } from "@/lib/analytics";
import styles from "./catalogue.module.css";

// Maps the /api/subscribe status to a fixed error_class. Never the email or the
// response text; the sanitizer drops anything outside this list.
function classifyNewsletterError(status: number) {
  if (status === 429) return "rate_limited";
  if (status === 400) return "invalid_email";
  if (status === 422) return "verification_missing";
  if (status === 403) return "verification_failed";
  return "unavailable";
}

type Status = "idle" | "loading" | "success" | "error";

// Cloudflare Turnstile guards /api/subscribe. The script is only fetched once a
// visitor touches the form, and the widget stays invisible unless Cloudflare
// needs them to interact. Responses are single use, so every attempt resets it.
const SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
const TURNSTILE_SCRIPT = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
// Long enough for an interactive challenge, including with assistive tech.
const CHALLENGE_WAIT_MS = 120_000;
const SCRIPT_DEADLINE_MS = 15_000;
// One deadline for the POST and its body. The server can spend about 3s on Turnstile
// and 5s on EmailOctopus, so this leaves room for a slow but healthy response.
const SUBMIT_DEADLINE_MS = 15_000;

type TurnstileApi = {
  render: (container: HTMLElement, options: Record<string, unknown>) => string;
  reset: (widgetId: string) => void;
  remove: (widgetId: string) => void;
};

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

let scriptPromise: Promise<TurnstileApi> | null = null;

function loadTurnstile(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  scriptPromise ??= new Promise<TurnstileApi>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = TURNSTILE_SCRIPT;
    script.async = true;
    // Any failure removes the script and clears the cache so a retry loads afresh.
    const giveUp = (reason: string) => {
      clearTimeout(deadline);
      script.remove();
      scriptPromise = null;
      reject(new Error(reason));
    };
    const deadline = setTimeout(() => giveUp("turnstile script timed out"), SCRIPT_DEADLINE_MS);
    script.onload = () => {
      if (!window.turnstile) return giveUp("turnstile missing");
      clearTimeout(deadline);
      resolve(window.turnstile);
    };
    script.onerror = () => giveUp("turnstile script failed");
    document.head.append(script);
  });
  return scriptPromise;
}

type Waiter = { resolve: (response: string) => void; reject: (error: Error) => void };
type ChallengeState = {
  widgetId: string | null;
  starting: Promise<string> | null;
  response: string | null;
  failed: boolean;
  unmounted: boolean;
  waiter: Waiter | null;
};

export function EmailSignupForm() {
  const [email, setEmail] = useState("");
  const [honeypot, setHoneypot] = useState(""); // Bot trap
  const [status, setStatus] = useState<Status>("idle");
  const [message, setMessage] = useState("");
  // The address was already on the list: finished like a signup, but no email is coming.
  const [duplicate, setDuplicate] = useState(false);
  // Until hydration there is no submit handler, so a native submit would navigate.
  const [hydrated, setHydrated] = useState(false);
  // The error is about the address itself, not the service, and it hasn't been edited since.
  const [addressRejected, setAddressRejected] = useState(false);

  const container = useRef<HTMLDivElement>(null);
  const emailInput = useRef<HTMLInputElement>(null);
  const honeypotInput = useRef<HTMLInputElement>(null);
  // Set while a submit has the field disabled, which drops focus on <body>.
  const submitted = useRef(false);
  const refocusing = useRef(false);
  const challenge = useRef<ChallengeState>({
    widgetId: null,
    starting: null,
    response: null,
    failed: false,
    unmounted: false,
    waiter: null,
  });

  useEffect(() => {
    const state = challenge.current;
    state.unmounted = false;
    // Anything typed before hydration lives only in the DOM; React's state starts
    // empty and would otherwise overwrite it on the next render.
    if (emailInput.current?.value) setEmail(emailInput.current.value.slice(0, 254));
    if (honeypotInput.current?.value) setHoneypot(honeypotInput.current.value);
    setHydrated(true);
    return () => {
      state.unmounted = true;
      if (state.widgetId) window.turnstile?.remove(state.widgetId);
      state.widgetId = null;
      state.starting = null;
    };
  }, []);

  // Once the field is enabled again after an error, give focus back, unless the visitor
  // has moved it somewhere else in the meantime.
  useEffect(() => {
    if (status === "loading" || !submitted.current) return;
    submitted.current = false;
    if (status !== "error" || document.activeElement !== document.body) return;
    // This isn't the visitor touching the form, so it mustn't start a new challenge.
    refocusing.current = true;
    emailInput.current?.focus({ preventScroll: true });
    refocusing.current = false;
  }, [status]);

  const startChallenge = (): Promise<string> => {
    const state = challenge.current;
    if (!SITE_KEY || !container.current) return Promise.reject(new Error("no site key"));
    const target = container.current;
    state.starting ??= loadTurnstile().then(
      (api) => {
        // Unmounted while the script loaded: the container is detached.
        if (state.unmounted || !target.isConnected) {
          state.starting = null;
          throw new Error("form unmounted");
        }
        try {
          state.widgetId = api.render(target, {
            sitekey: SITE_KEY,
            appearance: "interaction-only",
            theme: document.documentElement.dataset.theme === "dark" ? "dark" : "light",
            callback: (response: string) => {
              state.response = response;
              state.failed = false;
              state.waiter?.resolve(response);
            },
            "error-callback": () => {
              state.response = null;
              state.failed = true;
              state.waiter?.reject(new Error("challenge error"));
            },
            "expired-callback": () => {
              state.response = null;
            },
            "timeout-callback": () => {
              state.response = null;
            },
          });
        } catch (error) {
          state.starting = null; // let a retry render again
          throw error;
        }
        return state.widgetId;
      },
      (error: Error) => {
        state.starting = null;
        throw error;
      },
    );
    return state.starting;
  };

  const resetChallenge = () => {
    const state = challenge.current;
    state.response = null;
    state.failed = false;
    if (state.widgetId) window.turnstile?.reset(state.widgetId);
  };

  const awaitResponse = (): Promise<string> => {
    const state = challenge.current;
    if (state.response) return Promise.resolve(state.response);
    if (state.failed) return Promise.reject(new Error("challenge error"));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        state.waiter = null;
        reject(new Error("challenge timed out"));
      }, CHALLENGE_WAIT_MS);
      state.waiter = {
        resolve: (response) => {
          clearTimeout(timer);
          state.waiter = null;
          resolve(response);
        },
        reject: (error) => {
          clearTimeout(timer);
          state.waiter = null;
          reject(error);
        },
      };
    });
  };

  const fail = (text: string, aboutAddress = false) => {
    setAddressRejected(aboutAddress);
    setStatus("error");
    setMessage(text);
  };

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setAddressRejected(false);

    // Read the fields from the form itself: input typed before hydration never
    // reached state, but the visitor can see it and expects it to be sent.
    const fields = new FormData(e.currentTarget);
    const emailValue = String(fields.get("email") ?? email);
    const honeypotValue = String(fields.get("website") ?? honeypot);

    // Check honeypot (anti-bot): pretend it worked, send nothing.
    if (honeypotValue) {
      setStatus("success");
      setMessage("Almost done. Check your inbox and click the link to confirm your signup.");
      return;
    }

    const trimmedEmail = emailValue.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      fail("Please enter a valid email address.", true);
      return;
    }
    if (trimmedEmail.length > 254) {
      fail("That email address is too long.", true);
      return;
    }

    submitted.current = true;
    setStatus("loading");
    setMessage("");

    let turnstileResponse: string;
    try {
      await startChallenge();
      if (challenge.current.failed) resetChallenge(); // retry a widget that errored earlier
      turnstileResponse = await awaitResponse();
    } catch {
      resetChallenge();
      fail("Couldn't finish the human check. Turn off any blocker for this page, then try again.");
      return;
    }

    const controller = new AbortController();
    const deadline = setTimeout(() => controller.abort(), SUBMIT_DEADLINE_MS);
    try {
      const response = await fetch("/api/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: trimmedEmail, turnstileResponse }),
        signal: controller.signal,
      });
      // Read as text so a stalled body rejects into the catch below; only a
      // malformed body is tolerated.
      const raw = await response.text();
      let data: { error?: unknown; duplicate?: unknown; message?: unknown } = {};
      try {
        const parsed: unknown = JSON.parse(raw);
        if (parsed !== null && typeof parsed === "object") data = parsed;
      } catch {}
      resetChallenge(); // the response was spent either way

      if (response.ok) {
        capture("newsletter submitted", { result: "success" });
        const already = data.duplicate === true && typeof data.message === "string";
        setStatus("success");
        setDuplicate(already);
        setMessage(
          already
            ? String(data.message)
            : "Almost done. Check your inbox and click the link to confirm your signup.",
        );
        setEmail("");
      } else {
        capture("newsletter submitted", {
          result: "error",
          error_class: classifyNewsletterError(response.status),
        });
        fail(
          typeof data.error === "string" ? data.error : "Something went wrong. Try again.",
          response.status === 400,
        );
      }
    } catch {
      resetChallenge();
      capture("newsletter submitted", { result: "error", error_class: "network" });
      fail(
        controller.signal.aborted
          ? "That took too long. Please try again."
          : "Network error. Check your connection and try again.",
      );
    } finally {
      clearTimeout(deadline);
    }
  };

  const busy = status === "loading" || status === "success";

  return (
    <form
      method="post"
      onSubmit={handleSubmit}
      onFocusCapture={() => {
        if (SITE_KEY && !refocusing.current) startChallenge().catch(() => {});
      }}
      className={styles.signup}
      noValidate
    >
      <label htmlFor="signup-email" className={styles.signupLabel}>
        A note when something new ships. No spam.
      </label>
      <div className={styles.signupRow}>
        <input
          id="signup-email"
          type="email"
          ref={emailInput}
          name="email"
          placeholder="your@email.com"
          value={email}
          onChange={(e) => {
            setEmail(e.target.value.slice(0, 254));
            setAddressRejected(false);
          }}
          className={styles.signupInput}
          required
          disabled={busy}
          maxLength={254}
          autoComplete="email"
          inputMode="email"
          aria-invalid={addressRejected || undefined}
          aria-describedby={addressRejected ? "signup-message" : undefined}
        />

        {/* Honeypot field: hidden from people, visible to bots */}
        <input
          type="text"
          ref={honeypotInput}
          name="website"
          value={honeypot}
          onChange={(e) => setHoneypot(e.target.value)}
          className={styles.srOnly}
          tabIndex={-1}
          autoComplete="off"
          aria-hidden="true"
        />

        <button type="submit" className={styles.btnLine} disabled={!hydrated || busy}>
          {status === "loading"
            ? "Subscribing..."
            : status === "success"
              ? duplicate
                ? "Already signed up"
                : "Check your inbox"
              : "Notify me"}
        </button>
      </div>
      <noscript>
        <p className={styles.signupMsg}>Signing up needs JavaScript, and it's turned off here.</p>
      </noscript>
      {/* Turnstile renders here; interaction-only keeps it empty unless a challenge is needed */}
      <div ref={container} className={styles.signupChallenge} />
      <p
        id="signup-message"
        className={styles.signupMsg}
        data-state={status}
        role={status === "error" ? "alert" : "status"}
      >
        {message}
      </p>
    </form>
  );
}
