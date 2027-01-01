import { OtolithClient } from "./client";
import { engineLanguage, normalizeLanguage } from "./model-cache";
import { catalog } from "./models";
import type {
  ClientOptions,
  ClientState,
  Progress,
  Transcript,
} from "./types";

function sortedLanguages(): string[] {
  return Object.keys(catalog.language_models)
    .filter((code) => {
      try {
        engineLanguage(code);
        return true;
      } catch {
        return false;
      }
    })
    .sort((a, b) => a.localeCompare(b));
}

const HTMLElementBase = (
  typeof HTMLElement === "undefined" ? class {} : HTMLElement
) as typeof HTMLElement;

abstract class OtolithClientElement extends HTMLElementBase {
  protected client: OtolithClient | null = null;
  protected micPending = false;

  private state: ClientState = "idle";
  private connectedBefore = false;
  protected micButton!: HTMLButtonElement;
  protected statusEl!: HTMLElement;
  protected transcriptEl!: HTMLElement;
  protected valueEl: HTMLInputElement | null = null;

  protected abstract mount(): void;
  protected abstract currentLanguage(): string;
  protected abstract updateControls(state: ClientState): void;

  protected setStateAttribute(state: ClientState): void {
    this.dataset.state = state;
  }

  connectedCallback(): void {
    this.mount();
    this.micPending = false;
    const reconnect = this.connectedBefore;
    this.connectedBefore = true;
    this.initClient();
    this.state = "idle";
    this.transcriptEl.textContent = "";
    this.transcriptEl.dataset.partial = "false";
    this.setStateAttribute("idle");
    if (reconnect && this.valueEl) {
      this.valueEl.value = "";
      this.valueEl.dispatchEvent(new Event("input", { bubbles: true }));
    }
    this.statusEl.textContent = "Ready.";
    this.updateControls("idle");
  }

  disconnectedCallback(): void {
    this.micPending = false;
    const client = this.client;
    this.client = null;
    if (client) void client.close().catch(() => {});
  }

  private initClient(): void {
    const idleTimeout = this.numberAttribute("idle-timeout");
    const threads = this.numberAttribute("threads");
    const holder: { client: OtolithClient | null } = { client: null };
    const options: ClientOptions = {
      onState: (state) => {
        if (this.client === holder.client) this.onState(state);
      },
      onTranscript: (transcript) => {
        if (this.client === holder.client) this.onTranscript(transcript);
      },
      onProgress: (progress) => {
        if (this.client === holder.client) this.onProgress(progress);
      },
      onError: (error) => {
        if (this.client === holder.client) this.showError(error);
      },
    };
    if (idleTimeout !== undefined) options.idleTimeoutMs = idleTimeout;
    if (threads !== undefined && threads > 1) options.threads = threads;
    const client = new OtolithClient(options);
    holder.client = client;
    this.client = client;
  }

  private numberAttribute(name: string): number | undefined {
    const value = this.getAttribute(name);
    if (value === null || value === "") return undefined;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }

  protected toggleMicrophone(): Promise<void> {
    const client = this.client;
    if (!client || this.micPending) return Promise.resolve();
    this.micPending = true;
    this.micButton.disabled = true;
    const run = async (): Promise<void> => {
      try {
        if (this.micButton.getAttribute("aria-pressed") === "true") {
          await client.stopMicrophone();
        } else {
          await client.startMicrophone(this.currentLanguage());
        }
      } catch (error) {
        if (this.client === client) {
          this.showError(error instanceof Error ? error : new Error(String(error)));
        }
      } finally {
        if (this.client === client) {
          this.micPending = false;
          const state = this.currentState();
          this.micButton.disabled = state === "preparing" || state === "transcribing";
        }
      }
    };
    return run();
  }

  private currentState(): ClientState {
    return this.state;
  }

  protected transcribeFile(file: File): Promise<void> {
    const client = this.client;
    if (!client) return Promise.resolve();
    const run = async (): Promise<void> => {
      try {
        await client.transcribeFile(file, this.currentLanguage());
      } catch (error) {
        if (this.client === client) {
          this.showError(error instanceof Error ? error : new Error(String(error)));
        }
      }
    };
    return run();
  }

  private onState(state: ClientState): void {
    const previous = this.state;
    this.state = state;
    this.setStateAttribute(state);
    if (state === "preparing") this.statusEl.textContent = "Preparing model…";
    else if (state === "listening") this.statusEl.textContent = "Listening…";
    else if (state === "transcribing") this.statusEl.textContent = "Transcribing…";
    else if (state === "ready" || state === "idle") this.statusEl.textContent = "Ready.";
    else if (state === "error") this.statusEl.textContent = "Error.";
    this.updateControls(state);
    if (
      this.valueEl &&
      (previous === "listening" || previous === "transcribing") &&
      (state === "ready" || state === "idle")
    ) {
      this.valueEl.dispatchEvent(new Event("change", { bubbles: true }));
    }
  }

  private onTranscript(transcript: Transcript): void {
    this.transcriptEl.textContent = transcript.text;
    this.transcriptEl.dataset.partial = String(transcript.partial);
    if (this.valueEl) {
      this.valueEl.value = transcript.text;
      this.valueEl.dispatchEvent(new Event("input", { bubbles: true }));
    }
    this.dispatchEvent(new CustomEvent("otolith-transcript", { detail: transcript, bubbles: true }));
  }

  private onProgress(progress: Progress): void {
    if (progress.kind === "download") {
      const loaded = (progress.loaded / 1_000_000).toFixed(1);
      const total = (progress.total / 1_000_000).toFixed(1);
      if (progress.cached) {
        this.statusEl.textContent = `Loading cached ${progress.asset} (${total} MB)…`;
      } else if (progress.loaded >= progress.total) {
        this.statusEl.textContent = `Downloaded ${progress.asset} (${total} MB)…`;
      } else {
        this.statusEl.textContent = `Downloading ${progress.asset}: ${loaded} / ${total} MB…`;
      }
    } else {
      this.statusEl.textContent = `Transcribing… ${Math.round(progress.progress * 100)}%`;
    }
  }

  private showError(error: Error): void {
    this.statusEl.textContent = `Error: ${error.message}`;
  }
}

/**
 * Accessible, unstyled browser control:
 *
 *   <otolith-transcriber language="en"></otolith-transcriber>
 *
 * Optional attributes: idle-timeout (milliseconds), threads (opt-in, needs COOP/COEP).
 */
export class OtolithTranscriberElement extends OtolithClientElement {
  private rendered = false;

  private select!: HTMLSelectElement;
  private fileInput!: HTMLInputElement;

  protected mount(): void {
    if (!this.rendered) this.render();
    this.select.value = this.initialLanguage();
  }

  protected currentLanguage(): string {
    return this.select.value;
  }

  private initialLanguage(): string {
    const languages = sortedLanguages();
    const wanted = this.getAttribute("language");
    if (wanted) {
      const normalized = normalizeLanguage(wanted);
      const match = languages.find((code) => normalizeLanguage(code) === normalized);
      if (match) return match;
    }
    return languages.includes("en") ? "en" : (languages[0] ?? "en");
  }

  private render(): void {
    this.rendered = true;
    const id = `otolith-${++elementCount}`;
    const root = document.createElement("div");
    root.dataset.otolith = "root";

    const languageLabel = document.createElement("label");
    languageLabel.htmlFor = `${id}-language`;
    languageLabel.append("Language ");
    const select = document.createElement("select");
    select.id = `${id}-language`;
    select.dataset.language = "";
    for (const language of sortedLanguages()) {
      const option = document.createElement("option");
      option.value = language;
      option.textContent = language;
      select.append(option);
    }
    languageLabel.append(select);

    const fileLabel = document.createElement("label");
    fileLabel.htmlFor = `${id}-file`;
    fileLabel.append("Audio file ");
    const fileInput = document.createElement("input");
    fileInput.id = `${id}-file`;
    fileInput.type = "file";
    fileInput.accept = "audio/*,.wav,.mp3,.m4a,.flac,.ogg,.webm,.opus";
    fileInput.dataset.file = "";
    fileLabel.append(fileInput);

    const micButton = document.createElement("button");
    micButton.type = "button";
    micButton.dataset.mic = "";
    micButton.textContent = "Start microphone";
    micButton.setAttribute("aria-pressed", "false");

    const status = document.createElement("p");
    status.setAttribute("role", "status");
    status.dataset.status = "";
    status.textContent = "Ready.";

    const section = document.createElement("section");
    section.setAttribute("aria-label", "Transcript");
    const transcript = document.createElement("p");
    transcript.dataset.transcript = "";
    transcript.setAttribute("aria-live", "polite");
    transcript.setAttribute("aria-atomic", "true");
    section.append(transcript);

    root.append(languageLabel, fileLabel, micButton, status, section);
    this.append(root);

    this.select = select;
    this.fileInput = fileInput;
    this.micButton = micButton;
    this.statusEl = status;
    this.transcriptEl = transcript;

    micButton.addEventListener("click", () => {
      void this.toggleMicrophone();
    });
    fileInput.addEventListener("change", () => {
      const file = fileInput.files?.[0];
      fileInput.value = "";
      if (file) void this.transcribeFile(file);
    });
  }

  protected updateControls(state: ClientState): void {
    const busy = state === "preparing" || state === "transcribing";
    const listening = state === "listening";
    this.select.disabled = busy || listening;
    this.fileInput.disabled = busy || listening;
    this.micButton.disabled = busy;
    this.micButton.textContent = listening ? "Stop microphone" : "Start microphone";
    this.micButton.setAttribute("aria-pressed", listening ? "true" : "false");
  }
}

/**
 * Accessible, unstyled microphone field:
 *
 *   <otolith-mic language="en">
 *     ...button, status, live transcript and hidden value input...
 *   </otolith-mic>
 */
export class OtolithMicElement extends OtolithClientElement {
  protected mount(): void {
    const button = this.querySelector<HTMLButtonElement>("[data-mic]");
    const status = this.querySelector<HTMLElement>("[data-status]");
    const transcript = this.querySelector<HTMLElement>("[data-transcript]");
    if (!button || !status || !transcript) {
      throw new Error("otolith-mic requires [data-mic], [data-status] and [data-transcript] children");
    }
    this.statusEl = status;
    this.transcriptEl = transcript;
    this.valueEl = this.querySelector<HTMLInputElement>("[data-otolith-value]");
    if (this.micButton !== button) {
      this.micButton = button;
      button.addEventListener("click", () => {
        void this.toggleMicrophone();
      });
    }
  }

  protected currentLanguage(): string {
    return this.getAttribute("language")?.trim() || "en";
  }

  protected setStateAttribute(state: ClientState): void {
    this.statusEl.dataset.state = state;
  }

  protected updateControls(state: ClientState): void {
    const busy = state === "preparing" || state === "transcribing";
    const listening = state === "listening";
    this.micButton.disabled = busy;
    this.micButton.textContent = listening ? "Stop microphone" : "Start microphone";
    this.micButton.setAttribute("aria-pressed", listening ? "true" : "false");
  }
}

/**
 * Accessible, unstyled file field:
 *
 *   <otolith-file language="en">
 *     ...file input, status, live transcript and hidden value input...
 *   </otolith-file>
 */
export class OtolithFileElement extends OtolithClientElement {
  private fileInput: HTMLInputElement | null = null;

  protected mount(): void {
    const input = this.querySelector<HTMLInputElement>("[data-file]");
    const status = this.querySelector<HTMLElement>("[data-status]");
    const transcript = this.querySelector<HTMLElement>("[data-transcript]");
    if (!input || !status || !transcript) {
      throw new Error("otolith-file requires [data-file], [data-status] and [data-transcript] children");
    }
    this.statusEl = status;
    this.transcriptEl = transcript;
    this.valueEl = this.querySelector<HTMLInputElement>("[data-otolith-value]");
    if (this.fileInput !== input) {
      this.fileInput = input;
      input.addEventListener("change", () => {
        const file = input.files?.[0];
        input.value = "";
        if (file) void this.transcribeFile(file);
      });
    }
  }

  protected currentLanguage(): string {
    return this.getAttribute("language")?.trim() || "en";
  }

  protected setStateAttribute(state: ClientState): void {
    this.statusEl.dataset.state = state;
  }

  protected updateControls(state: ClientState): void {
    const busy = state === "preparing" || state === "transcribing";
    const listening = state === "listening";
    if (this.fileInput) this.fileInput.disabled = busy || listening;
  }
}

let elementCount = 0;

export function defineOtolithTranscriber(tag = "otolith-transcriber"): void {
  if (typeof customElements === "undefined") return;
  if (!customElements.get(tag)) customElements.define(tag, OtolithTranscriberElement);
}

export function defineOtolithComponents(): void {
  if (typeof customElements === "undefined") return;
  if (!customElements.get("otolith-mic")) {
    customElements.define("otolith-mic", OtolithMicElement);
  }
  if (!customElements.get("otolith-file")) {
    customElements.define("otolith-file", OtolithFileElement);
  }
}

export type { ClientOptions, ClientState, Progress, Transcript };
