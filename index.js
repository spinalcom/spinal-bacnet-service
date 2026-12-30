const path = require("path");
const dotenv = require("dotenv");
dotenv.config({ path: path.resolve(__dirname, ".env") });

const { launchBacnetService, stopBacnetService, SERVICE_NAME } = require("./dist");

const port = process.env.PORT || 47810;

// arrêt (pm2, Ctrl+C) : abonnements COV annulés auprès des automates avant de quitter ; pm2 tue le processus après 1,6 s
let stopping = false;
async function shutdown(signal) {
	if (stopping) return;
	stopping = true;
	const { total, cancelled } = await stopBacnetService(1000);
	console.log(`Bacnet service stopped (${signal})${total ? `, ${cancelled}/${total} COV subscription(s) cancelled` : ""}.`);
	process.exit(0);
}
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

launchBacnetService(port, SERVICE_NAME)
	.then(async (result) => {
		if (result) {
			console.log("Bacnet service launched. You can now use the Bacnet service.");
		}
	})
	.catch((err) => {
		console.error(`Failed to launch Bacnet service: ${err}`);
	});
