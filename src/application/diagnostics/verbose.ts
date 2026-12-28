import type { DiagnosticInput } from "./logger";
type Actor = Pick<DiagnosticInput, "actor_key" | "actor_name">;
export class VerboseSwitch {
    private until = 0;
    private timer?: ReturnType<typeof setTimeout>;
    constructor(private readonly emit: (input: DiagnosticInput) => void, private readonly now = Date.now) { }
    turnOn(actor: Actor = {}) {
        this.isOn();
        this.until = this.now() + 30 * 60000;
        clearTimeout(this.timer);
        this.timer = setTimeout(() => { this.isOn(); }, Math.max(0, this.until - this.now()));
        this.timer.unref?.();
        this.emit({ action: "diagnostics.verbose_on", ...actor });
        return new Date(this.until).toISOString();
    }
    turnOff(actor: Actor = {}) {
        if (!this.until)
            return;
        this.until = 0;
        clearTimeout(this.timer);
        this.emit({ action: "diagnostics.verbose_off", ...actor });
    }
    isOn() { if (this.until && this.now() >= this.until)
        this.turnOff(); return !!this.until; }
    state(): {
        on: false;
    } | {
        on: true;
        until: string;
    } { return this.isOn() ? { on: true, until: new Date(this.until).toISOString() } : { on: false }; }
}
