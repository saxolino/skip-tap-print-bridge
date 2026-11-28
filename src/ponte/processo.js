/**
 * processo — errori mai gestiti: si scrivono e il programma resta acceso.
 * Un errore grave (eccezione non presa) lo chiude con codice 1: il servizio
 * (launchd KeepAlive, systemd Restart=always, Operazioni pianificate di
 * Windows) lo riaccende da solo, vedi install.sh / install-windows.ps1.
 */
function proteggiProcesso(proc = process, log = console) {
  proc.on("unhandledRejection", (motivo) => {
    log.error("[Server] errore non gestito (il ponte resta acceso):", motivo && motivo.message ? motivo.message : motivo);
  });
  proc.on("uncaughtException", (err) => {
    log.error("[Server] errore grave, il servizio riavvia il ponte:", err && err.message ? err.message : err);
    proc.exit(1);
  });
}

module.exports = { proteggiProcesso };
