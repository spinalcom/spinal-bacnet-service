/*
 * Contexte de la requête IPC en cours d'exécution.
 *
 * Chaque requête reçue de l'organ s'exécute dans un AsyncLocalStorage qui porte son échéance,
 * son état d'annulation et un canal de progression. Les boucles longues (liste d'objets fragmentée,
 * détail des objets, …) appellent throwIfCancelled() / reportProgress() sans que la signature des
 * méthodes de BacnetUtilities change : hors requête IPC (tests, appel direct), ces fonctions ne font rien.
 */
import { AsyncLocalStorage } from "node:async_hooks";

export interface ProgressInfo {
	/** étape courante, ex. "objectList", "objectDetail" */
	stage: string;
	done?: number;
	total?: number;
	message?: string;
	/** pas en échec : signalé à l'organ, mais ne repousse pas l'échéance de la requête */
	failed?: boolean;
}

export interface RequestContext {
	id: string;
	name: string;
	/** timestamp (ms) au-delà duquel la requête est abandonnée */
	deadline: number;
	cancelled: boolean;
	reason?: "cancelled" | "timeout" | "disconnected";
	progress?: (info: ProgressInfo) => void;
}

export class RequestCancelledError extends Error {
	constructor(
		message: string,
		public readonly reason: RequestContext["reason"] = "cancelled",
	) {
		super(message);
		this.name = "RequestCancelledError";
	}
}

const storage = new AsyncLocalStorage<RequestContext>();

export function runWithRequestContext<T>(context: RequestContext, fn: () => Promise<T>): Promise<T> {
	return storage.run(context, fn);
}

export function currentRequest(): RequestContext | undefined {
	return storage.getStore();
}

/** Lève RequestCancelledError si la requête courante a été annulée ou a dépassé son échéance. */
export function throwIfCancelled(): void {
	const context = storage.getStore();
	if (!context) return;

	if (!context.cancelled && Date.now() > context.deadline) {
		context.cancelled = true;
		context.reason = "timeout";
	}

	if (context.cancelled) {
		const why = context.reason === "timeout" ? "deadline exceeded" : context.reason || "cancelled";
		throw new RequestCancelledError(`[${context.name}] request aborted (${why})`, context.reason);
	}
}

export function reportProgress(info: ProgressInfo): void {
	const context = storage.getStore();
	if (!context?.progress) return;
	try {
		context.progress(info);
	} catch (error) {
		/* la progression est informative : une erreur d'envoi ne doit pas interrompre la requête */
	}
}
