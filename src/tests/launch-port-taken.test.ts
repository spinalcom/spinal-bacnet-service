/*
 * Lancement du service quand son port IPC est déjà pris (course entre deux organs en mode « auto »,
 * ou `lsof` absent / programme d'un autre utilisateur) : le lancement doit échouer, pas rester bloqué.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
process.env.BACNET_SERVICE_KEY = "cle-de-test-du-service-bacnet-0123456789"; // ne pas créer de clé dans le compte qui lance les tests
import { launchBacnetService } from "../utils/functions";

test("port IPC déjà pris et invisible pour la vérification préalable : échec du lancement, sans blocage", async () => {
	const port = 46950 + Math.floor(Math.random() * 40);
	const blocker = net.createServer();
	await new Promise<void>((resolve) => blocker.listen(port, "127.0.0.1", resolve));
	const path = process.env.PATH;
	process.env.PATH = ""; // lsof introuvable : la vérification préalable ne voit rien
	try {
		const outcome = await Promise.race([
			launchBacnetService(port, "test-port-pris").then(
				() => "lancé",
				(error: any) => `échec ${error.code || error.message}`,
			),
			new Promise((resolve) => setTimeout(() => resolve("bloqué"), 3000)),
		]);
		assert.equal(outcome, "échec EADDRINUSE");
	} finally {
		process.env.PATH = path;
		blocker.close();
	}
});
