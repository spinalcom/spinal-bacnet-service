"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.RequestCancelledError = void 0;
exports.runWithRequestContext = runWithRequestContext;
exports.currentRequest = currentRequest;
exports.throwIfCancelled = throwIfCancelled;
exports.reportProgress = reportProgress;
/*
 * Contexte de la requête IPC en cours d'exécution.
 *
 * Chaque requête reçue de l'organ s'exécute dans un AsyncLocalStorage qui porte son échéance,
 * son état d'annulation et un canal de progression. Les boucles longues (liste d'objets fragmentée,
 * détail des objets, …) appellent throwIfCancelled() / reportProgress() sans que la signature des
 * méthodes de BacnetUtilities change : hors requête IPC (tests, appel direct), ces fonctions ne font rien.
 */
const node_async_hooks_1 = require("node:async_hooks");
class RequestCancelledError extends Error {
    constructor(message, reason = "cancelled") {
        super(message);
        this.reason = reason;
        this.name = "RequestCancelledError";
    }
}
exports.RequestCancelledError = RequestCancelledError;
const storage = new node_async_hooks_1.AsyncLocalStorage();
function runWithRequestContext(context, fn) {
    return storage.run(context, fn);
}
function currentRequest() {
    return storage.getStore();
}
/** Lève RequestCancelledError si la requête courante a été annulée ou a dépassé son échéance. */
function throwIfCancelled() {
    const context = storage.getStore();
    if (!context)
        return;
    if (!context.cancelled && Date.now() > context.deadline) {
        context.cancelled = true;
        context.reason = "timeout";
    }
    if (context.cancelled) {
        const why = context.reason === "timeout" ? "deadline exceeded" : context.reason || "cancelled";
        throw new RequestCancelledError(`[${context.name}] request aborted (${why})`, context.reason);
    }
}
function reportProgress(info) {
    const context = storage.getStore();
    if (!(context === null || context === void 0 ? void 0 : context.progress))
        return;
    try {
        context.progress(info);
    }
    catch (error) {
        /* la progression est informative : une erreur d'envoi ne doit pas interrompre la requête */
    }
}
//# sourceMappingURL=requestContext.js.map