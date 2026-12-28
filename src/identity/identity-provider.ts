import type { ActorAssurance } from "@/shared/enumerations";
export type { ActorAssurance };

export interface ActorIdentity {
  userId: string;
  displayName: string;
  assurance: ActorAssurance;
}

export interface IdentityProvider {
  getCurrentActor(): Promise<ActorIdentity>;
}
