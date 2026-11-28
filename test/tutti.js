/**
 * Tutti i test del ponte con il runner di Node (node:test), senza dipendenze.
 * Funziona da Node 18. `npm test` lancia prima test/run.js (renderer e
 * profili), poi questo.
 */
require("./comande.test");
require("./rotte.test");
require("./fiscale-driver.test");
require("./fiscale-ciclo.test");
require("./scoperta.test");
require("./app.test");
require("./statoCarta.test");
require("./abbina.test");
require("./ponteLocale.test");
