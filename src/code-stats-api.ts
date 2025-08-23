import { Pulse } from "./pulse";
import { getISOTimestamp, getLanguageName } from "./utils";
import * as axios from "axios";
import * as fs from "fs";
import * as path from "path";

export class CodeStatsAPI {
  private API_KEY: string = null;
  private USER_NAME: string = null;
  private UPDATE_URL: string = "https://codestats.net/api/";
  private axios: axios.AxiosInstance = null;
  private context: any; // VS Code ExtensionContext
  private flushing: bool = false;

  constructor(apiKey: string, apiURL: string, userName: string, context?: any) {
    this.context = context || { globalStorageUri: { fsPath: "." } };
    this.updateSettings(apiKey, apiURL, userName);

    // Attempt to flush queue after startup
    setTimeout(() => this.flushQueue(), 1000);
  }

  private getQueueFile(): string {
    const dir = this.context.globalStorageUri.fsPath;
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    return path.join(dir, "code-stats-offlineQueue.json");
  }

  private loadQueue(): Array<ApiJSON> {
    const file = this.getQueueFile();
    if (!fs.existsSync(file)) return [];
    try {
      return JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      return [];
    }
  }

  private saveQueue(queue: Array<ApiJSON>): void {
    fs.writeFileSync(this.getQueueFile(), JSON.stringify(queue, null, 2));
  }

  public updateSettings(apiKey: string, apiURL: string, userName: string) {
    this.API_KEY = apiKey;
    this.UPDATE_URL = apiURL;
    this.USER_NAME = userName;

    if (!this.API_KEY) return;

    this.axios = axios.default.create({
      baseURL: this.UPDATE_URL,
      timeout: 10000,
      headers: {
        "X-API-Token": this.API_KEY,
        "Content-Type": "application/json",
      },
    });
  }

  private async delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  private async flushQueue(): Promise<void> {
    if (!this.axios) return;
    if (this.flushing) return; // don't allow overlapping calls to flushQueue, or we risk duplicating pulses
    this.flushing = true; // lock
    let queue = this.loadQueue();
    if (!queue.length) return;

    const remaining: Array<ApiJSON> = [];
    for (const payload of queue) {
      try {
        await this.axios.post("my/pulses", JSON.stringify(payload));

      } catch (err: any) {
        const status = err?.response?.status;

        if (status && status >= 400 && status < 500) {
          // client error, don't retry
          console.log(
            `Dropping queued pulse (status ${status}):`,
            JSON.stringify(payload)
          );
        } else {
          // network/5xx error, retry later
          console.log(
            `Failed to send queued pulse (status: ${status ?? "network"}), keeping it`
          );
          remaining.push(payload);
        }
      }

      // 10s pause to avoid stressing the server
      await this.delay(10000);

    }
    this.saveQueue(remaining);
    this.flushing = false; // unlock
  }

  public sendUpdate(pulse: Pulse): axios.AxiosPromise {
    if (!this.axios) return null;

    const data = new ApiJSON(new Date());
    for (let lang of pulse.xps.keys()) {
      const languageName: string = getLanguageName(lang);
      const xp: number = pulse.getXP(lang);
      data.xps.push(new ApiXP(languageName, xp));
    }

    const json: string = JSON.stringify(data);
    console.log(`JSON: ${json}`);

    return this.axios
      .post("my/pulses", json)
      .then(() => {
        pulse.reset();
        this.flushQueue(); // attempt any queued pulses
      })
      .catch((err: any) => {
        const status = err?.response?.status;

        if (status && status >= 400 && status < 500) {
          console.log(
            `Dropping invalid pulse (status ${status}):`,
            JSON.stringify(data)
          );
          pulse.reset();
        } else {
          console.log("Failed to send update, appending to queue:", err);
          const queue = this.loadQueue();
          queue.push(data);
          this.saveQueue(queue);
          pulse.reset(); // reset pulse so we don't double-count stored data
        }
      });
  }


  public getProfile(): axios.AxiosPromise {
    if (!this.axios) return null;
    return this.axios
      .get(`users/${this.USER_NAME}`)
      .then((res) => res.data)
      .catch((err) => {
        console.log(err);
        return null;
      });
  }
}

class ApiJSON {
  coded_at: string;
  xps: Array<ApiXP>;

  constructor(date: Date) {
    this.coded_at = getISOTimestamp(date);
    this.xps = new Array<ApiXP>();
  }
}

class ApiXP {
  language: string;
  xp: number;

  constructor(language: string, xp: number) {
    this.language = language;
    this.xp = xp;
  }
}
