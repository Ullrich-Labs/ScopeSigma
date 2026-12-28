import { diagnosticActor } from "../request-actor";
import { z } from "zod";
import { ClientBuckets } from "../client-buckets";
import { requestClientKey } from "@/config/client-address";
import { EventWindow, readDiagnosticBody, diagnosticFailure, diagnosticResponse } from "./client-events";
import type { VerboseSwitch } from "./verbose";
export function createVerboseHandler(verbose: VerboseSwitch, now = () => performance.now()) {
    const global = new EventWindow(30, now), clients = new ClientBuckets(() => new EventWindow(10, now), 60000, now);
    return diagnosticResponse(async (request: Request) => {
        const body = await readDiagnosticBody(request, 1024);
        if ("response" in body)
            return body.response;
        let value: unknown;
        try {
            value = JSON.parse(body.text);
        }
        catch {
            return diagnosticFailure(400);
        }
        const parsed = z.object({ on: z.boolean() }).strict().safeParse(value);
        if (!parsed.success)
            return diagnosticFailure(400);
        const client = clients.get(requestClientKey(request));
        if (!client.check(1) || !global.check(1))
            return diagnosticFailure(429, true);
        client.take(1);
        global.take(1);
        if (parsed.data.on)
            verbose.turnOn(diagnosticActor(request));
        else
            verbose.turnOff(diagnosticActor(request));
        return Response.json({ verbose: verbose.state() }, { headers: { "Cache-Control": "no-store" } });
    });
}
