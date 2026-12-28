/** A bounded best-effort drain: active writes may finish, but never hold server exit. */
export class DiagnosticShutdown {
  private pending?: Promise<void>;
  constructor(private readonly stopTimers:()=>void,private readonly flush:()=>Promise<void>,private readonly close:()=>Promise<unknown>,private readonly timeout=1500){}
  stop():Promise<void> {
    return this.pending ??= this.drain();
  }
  private async drain() {
    this.stopTimers();
    let timer:ReturnType<typeof setTimeout>;
    const deadline=new Promise<void>(resolve=>{timer=setTimeout(resolve,this.timeout);});
    try {await Promise.race([(async()=>{await this.flush();})().catch(()=>{}),deadline]);
      await Promise.race([this.close().then(()=>{}).catch(()=>{}),deadline]);
    } finally {clearTimeout(timer!);}
  }
}
