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

/**
 * Accessible, unstyled browser control:
 *
 *   <otolith-transcriber language="en"></otolith-transcriber>
 *
 * Optional attributes: idle-timeout (milliseconds), threads (opt-in, needs COOP/COEP).
 */
export class OtolithTranscriberElement extends HTMLElementBase {
  private client: OtolithClient | null = null;
  private rendered = false;
  private micPending = false;

  private select!: HTMLSelectElement;
  private fileInput!: HTMLInputElement;
  private micButton!: HTMLButtonElement;
  private statusEl!: HTMLElement;
  private transcriptEl!: HTMLElement;

  connectedCallback(): void {
    if (!this.rendered) this.render();
    this.micPending = false;
    this.select.value = this.initialLanguage();
    this.initClient();
    this.transcriptEl.textContent = "";
    this.transcriptEl.dataset.partial = "false";
    this.dataset.state = "idle";
    this.statusEl.textContent = "Ready.";
    this.updateControls("idle");
  }

  disconnectedCallback(): void {
    this.micPending = false;
    const client = this.client;
    this.client = null;
    if (client) void client.close().catch(() => {});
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

  private async toggleMicrophone(): Promise<void> {
    const client = this.client;
    if (!client || this.micPending) return;
    this.micPending = true;
    this.micButton.disabled = true;
    try {
      if (this.micButton.getAttribute("aria-pressed") === "true") {
        await client.stopMicrophone();
      } else {
        await client.startMicrophone(this.select.value);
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
  }

  private currentState(): ClientState {
    return (this.dataset.state as ClientState | undefined) ?? "idle";
  }

  private async transcribeFile(file: File): Promise<void> {
    const client = this.client;
    if (!client) return;
    try {
      await client.transcribeFile(file, this.select.value);
    } catch (error) {
      if (this.client === client) {
        this.showError(error instanceof Error ? error : new Error(String(error)));
      }
    }
  }

  private onState(state: ClientState): void {
    this.dataset.state = state;
    if (state === "preparing") this.statusEl.textContent = "Preparing model…";
    else if (state === "listening") this.statusEl.textContent = "Listening…";
    else if (state === "transcribing") this.statusEl.textContent = "Transcribing…";
    else if (state === "ready" || state === "idle") this.statusEl.textContent = "Ready.";
    else if (state === "error") this.statusEl.textContent = "Error.";
    this.updateControls(state);
  }

  private updateControls(state: ClientState): void {
    const busy = state === "preparing" || state === "transcribing";
    const listening = state === "listening";
    this.select.disabled = busy || listening;
    this.fileInput.disabled = busy || listening;
    this.micButton.disabled = busy;
    this.micButton.textContent = listening ? "Stop microphone" : "Start microphone";
    this.micButton.setAttribute("aria-pressed", listening ? "true" : "false");
  }

  private onTranscript(transcript: Transcript): void {
    this.transcriptEl.textContent = transcript.text;
    this.transcriptEl.dataset.partial = String(transcript.partial);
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

let elementCount = 0;

export function defineOtolithTranscriber(tag = "otolith-transcriber"): void {
  if (typeof customElements === "undefined") return;
  if (!customElements.get(tag)) customElements.define(tag, OtolithTranscriberElement);
}

export type { ClientOptions, ClientState, Progress, Transcript };
