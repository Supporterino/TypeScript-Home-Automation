import type {
  NanoleafDeviceInfo,
  NanoleafPanelLayout,
  NanoleafState,
  NanoleafStateSet,
} from "@ts-ha/shared/types/nanoleaf";
import type { Logger } from "pino";
import type { HttpClient } from "../http/http-client.js";

/** Configuration for registering a Nanoleaf device. */
export interface NanoleafDeviceConfig {
  /** IP address, hostname, or URL of the Nanoleaf device. */
  host: string;
  /** Auth token generated via pairing (`POST /api/v1/new`); never exposed or logged. */
  token: string;
  /** Port override (default: 16021). */
  port?: number;
}

/** A registered Nanoleaf device with its resolved base URL. */
interface NanoleafDevice {
  name: string;
  baseUrl: string;
}

/** Service for Nanoleaf devices over their local HTTP API; request URLs embed the auth token and must never be logged. */
export class NanoleafService {
  private readonly devices: Map<string, NanoleafDevice> = new Map();

  constructor(
    private readonly http: HttpClient,
    private readonly logger: Logger,
  ) {}

  /** Register a Nanoleaf device by name; the host may be an IP, hostname, mDNS name, or URL. */
  register(name: string, config: NanoleafDeviceConfig): void {
    const host = this.normalizeHost(config.host);
    const port = config.port ?? 16021;
    const baseUrl = `http://${host}:${port}/api/v1/${config.token}`;
    this.devices.set(name, { name, baseUrl });
    this.logger.info({ name, host, port }, "Nanoleaf device registered");
  }

  /** Register multiple Nanoleaf devices at once. */
  registerMany(devices: Record<string, NanoleafDeviceConfig>): void {
    for (const [name, config] of Object.entries(devices)) {
      this.register(name, config);
    }
  }

  /** Return registered device names only; the auth token is never exposed or logged. */
  getDevices(): string[] {
    return Array.from(this.devices.keys());
  }

  /** Check whether a registered device responds, treating any failure as unreachable. */
  async isReachable(name: string): Promise<boolean> {
    try {
      await this.getDeviceInfo(name);
      return true;
    } catch {
      return false;
    }
  }

  /** Turn the device on. */
  async turnOn(name: string): Promise<void> {
    this.logger.info({ device: name }, "Turning Nanoleaf on");
    await this.setState(name, { on: { value: true } });
  }

  /** Turn the device off. */
  async turnOff(name: string): Promise<void> {
    this.logger.info({ device: name }, "Turning Nanoleaf off");
    await this.setState(name, { on: { value: false } });
  }

  /** Toggle power; rejects state without a boolean `on.value`. */
  async toggle(name: string): Promise<void> {
    const state = await this.getState(name);
    if (state.on === null || typeof state.on !== "object" || typeof state.on.value !== "boolean") {
      throw new Error(
        `Nanoleaf device "${name}" returned a state without a valid on.value field; cannot toggle`,
      );
    }
    const newValue = !state.on.value;
    this.logger.info({ device: name, on: newValue }, "Toggling Nanoleaf");
    await this.setState(name, { on: { value: newValue } });
  }

  /** Set brightness 0-100 (clamped), with an optional transition time in seconds. */
  async setBrightness(name: string, value: number, duration?: number): Promise<void> {
    const clamped = Math.max(0, Math.min(100, Math.round(value)));
    if (clamped !== value) {
      this.logger.warn(
        { device: name, requested: value, clamped },
        "Brightness clamped to 0-100 range",
      );
    }
    this.logger.info(
      { device: name, brightness: clamped, duration },
      "Setting Nanoleaf brightness",
    );
    await this.setState(name, {
      brightness: duration !== undefined ? { value: clamped, duration } : { value: clamped },
    });
  }

  /** Set color by hue (0-360) and saturation (0-100), clamped. */
  async setColor(name: string, hue: number, saturation: number): Promise<void> {
    const clampedHue = Math.max(0, Math.min(360, Math.round(hue)));
    const clampedSat = Math.max(0, Math.min(100, Math.round(saturation)));
    this.logger.info(
      { device: name, hue: clampedHue, saturation: clampedSat },
      "Setting Nanoleaf color",
    );
    await this.setState(name, {
      hue: { value: clampedHue },
      sat: { value: clampedSat },
    });
  }

  /** Set color temperature in Kelvin (1200-6500), clamped. */
  async setColorTemp(name: string, value: number): Promise<void> {
    const clamped = Math.max(1200, Math.min(6500, Math.round(value)));
    if (clamped !== value) {
      this.logger.warn(
        { device: name, requested: value, clamped },
        "Color temperature clamped to 1200-6500 range",
      );
    }
    this.logger.info({ device: name, colorTemp: clamped }, "Setting Nanoleaf color temperature");
    await this.setState(name, { ct: { value: clamped } });
  }

  /** Set multiple state properties at once. */
  async setState(name: string, state: NanoleafStateSet): Promise<void> {
    await this.put(name, "/state", state);
  }

  /** Get the full device state. */
  async getState(name: string): Promise<NanoleafState> {
    const info = await this.get<NanoleafDeviceInfo>(name, "");
    if (
      info === null ||
      typeof info !== "object" ||
      info.state === null ||
      typeof info.state !== "object"
    ) {
      throw new Error(
        `Nanoleaf device "${name}" returned a malformed device info response lacking the expected state object`,
      );
    }
    return info.state;
  }

  /** List available effect names. */
  async getEffects(name: string): Promise<string[]> {
    return this.get<string[]>(name, "/effects/effectsList");
  }

  /** Get the currently active effect name. */
  async getCurrentEffect(name: string): Promise<string> {
    return this.get<string>(name, "/effects/select");
  }

  /** Activate an effect by name. */
  async setEffect(name: string, effectName: string): Promise<void> {
    this.logger.info({ device: name, effect: effectName }, "Setting Nanoleaf effect");
    await this.put(name, "/effects", { select: effectName });
  }

  /** Get full device information (name, serial, firmware, model, etc.). */
  async getDeviceInfo(name: string): Promise<NanoleafDeviceInfo> {
    return this.get<NanoleafDeviceInfo>(name, "");
  }

  /** Get the panel layout (positions and IDs of all panels). */
  async getPanelLayout(name: string): Promise<NanoleafPanelLayout> {
    return this.get<NanoleafPanelLayout>(name, "/panelLayout/layout");
  }

  /** Flash the panels for identification. */
  async identify(name: string): Promise<void> {
    this.logger.info({ device: name }, "Identifying Nanoleaf device");
    await this.put(name, "/identify", {});
  }

  /** Normalize a host string by stripping scheme, trailing slashes, and a default `:16021` port. */
  private normalizeHost(host: string): string {
    let normalized = host.trim();
    normalized = normalized.replace(/^https?:\/\//, "");
    normalized = normalized.replace(/\/+$/, "");
    // Strip a default port (we add it ourselves)
    normalized = normalized.replace(/:16021$/, "");
    return normalized;
  }

  /** Look up a registered device by name. */
  private getDevice(name: string): NanoleafDevice {
    const device = this.devices.get(name);
    if (!device) {
      throw new Error(
        `Nanoleaf device "${name}" is not registered. Call nanoleaf.register("${name}", { host, token }) first.`,
      );
    }
    return device;
  }

  /** GET request to a Nanoleaf device. */
  private async get<T>(name: string, path: string): Promise<T> {
    const device = this.getDevice(name);
    const url = `${device.baseUrl}${path}`;
    const response = await this.http.get<T>(url);

    if (!response.ok) {
      const errMsg = `Nanoleaf GET ${path} failed for "${name}": HTTP ${response.status}`;
      this.logger.error({ device: name, path, status: response.status }, errMsg);
      throw new Error(errMsg);
    }

    return response.data;
  }

  /** PUT request to a Nanoleaf device. */
  private async put(name: string, path: string, body: unknown): Promise<void> {
    const device = this.getDevice(name);
    const url = `${device.baseUrl}${path}`;
    const response = await this.http.put(url, body);

    if (!response.ok) {
      const errMsg = `Nanoleaf PUT ${path} failed for "${name}": HTTP ${response.status}`;
      this.logger.error({ device: name, path, status: response.status }, errMsg);
      throw new Error(errMsg);
    }
  }
}
