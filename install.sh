#!/bin/bash
# Stampanti Skip Tap — programma per il PC — installer per macOS/Linux
# Installa il bridge COME SERVIZIO PERSISTENTE: parte al login dell'utente e
# si riavvia da solo se crasha o se la macchina viene riavviata.
#   macOS → launchd (LaunchAgent, KeepAlive + RunAtLoad)
#   Linux → systemd --user (Restart=always + linger per partire al boot)
# Esegui con:
#   curl -fsSL https://raw.githubusercontent.com/saxolino/skip-tap-print-bridge/main/install.sh | bash

set -e

INSTALL_DIR="$HOME/skip-tap-print-bridge"
REPO_URL="https://github.com/saxolino/skip-tap-print-bridge.git"
SERVICE_LABEL="com.skiptap.printbridge"

echo ""
echo "  ╔══════════════════════════════════════════╗"
echo "  ║   Stampanti Skip Tap — Installer          ║"
echo "  ╚══════════════════════════════════════════╝"
echo ""

# --- Node.js -----------------------------------------------------------------
if ! command -v node &> /dev/null; then
  echo "  ❌ Node.js non trovato."
  echo ""
  if [[ "$OSTYPE" == "darwin"* ]]; then
    echo "  Installa con: brew install node"
    echo "  (Se non hai Homebrew: https://brew.sh)"
  else
    echo "  Installa con: sudo apt install nodejs npm"
    echo "  oppure: curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash - && sudo apt install -y nodejs"
  fi
  exit 1
fi

NODE_BIN="$(command -v node)"
NODE_VERSION="$(node -v)"
echo "  ✓ Node.js $NODE_VERSION trovato ($NODE_BIN)"

# --- Clone / update ----------------------------------------------------------
if [ -d "$INSTALL_DIR/.git" ]; then
  echo "  ✓ Directory esistente, aggiornamento..."
  cd "$INSTALL_DIR"
  git pull origin main 2>/dev/null || true
elif [ -d "$INSTALL_DIR" ]; then
  echo "  ✓ Directory esistente (no git), uso così com'è..."
  cd "$INSTALL_DIR"
else
  echo "  → Download in corso..."
  git clone "$REPO_URL" "$INSTALL_DIR"
  cd "$INSTALL_DIR"
fi

# --- Dipendenze --------------------------------------------------------------
echo "  → Installazione dipendenze..."
npm install --production --silent

# --- config.json -------------------------------------------------------------
if [ ! -f "config.json" ]; then
  cat > config.json << 'CONF'
{
  "port": 9100,
  "printers": []
}
CONF
  echo "  ✓ config.json creato (vuoto — le stampanti si configurano dalla dashboard)"
fi

# --- start.sh (utile per avvio manuale/debug) --------------------------------
cat > "$INSTALL_DIR/start.sh" << 'LAUNCH'
#!/bin/bash
cd "$(dirname "$0")"
exec node src/server.js
LAUNCH
chmod +x "$INSTALL_DIR/start.sh"

# ============================================================================
# Installazione del SERVIZIO persistente
# ============================================================================
install_macos_service() {
  local plist_dir="$HOME/Library/LaunchAgents"
  local plist="$plist_dir/$SERVICE_LABEL.plist"
  local log_dir="$INSTALL_DIR/logs"
  mkdir -p "$plist_dir" "$log_dir"

  # Se già caricato, scaricalo prima (evita "service already loaded")
  launchctl unload "$plist" 2>/dev/null || true

  cat > "$plist" << PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>$SERVICE_LABEL</string>
    <key>ProgramArguments</key>
    <array>
        <string>$NODE_BIN</string>
        <string>$INSTALL_DIR/src/server.js</string>
    </array>
    <key>WorkingDirectory</key>
    <string>$INSTALL_DIR</string>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <true/>
    <key>ThrottleInterval</key>
    <integer>5</integer>
    <key>StandardOutPath</key>
    <string>$log_dir/bridge.log</string>
    <key>StandardErrorPath</key>
    <string>$log_dir/bridge.error.log</string>
</dict>
</plist>
PLIST

  launchctl load "$plist"
  echo "  ✓ Servizio launchd installato e avviato ($SERVICE_LABEL)"
  echo "    Log: $log_dir/bridge.log"
  echo "    Stop:    launchctl unload \"$plist\""
  echo "    Riavvio: launchctl unload \"$plist\" && launchctl load \"$plist\""
}

install_linux_service() {
  local unit_dir="$HOME/.config/systemd/user"
  local unit="$unit_dir/skiptap-printbridge.service"
  mkdir -p "$unit_dir"

  cat > "$unit" << UNIT
[Unit]
Description=Stampanti Skip Tap
After=network.target

[Service]
Type=simple
WorkingDirectory=$INSTALL_DIR
ExecStart="$NODE_BIN" "$INSTALL_DIR/src/server.js"
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
UNIT

  if command -v systemctl &> /dev/null; then
    systemctl --user daemon-reload
    systemctl --user enable --now skiptap-printbridge.service
    # linger: il servizio utente parte al boot anche senza login interattivo
    loginctl enable-linger "$USER" 2>/dev/null || \
      echo "  ⚠ Non ho potuto abilitare 'linger' (serve sudo). Il bridge partirà al login."
    echo "  ✓ Servizio systemd --user installato e avviato (skiptap-printbridge)"
    echo "    Stato: systemctl --user status skiptap-printbridge"
    echo "    Log:   journalctl --user -u skiptap-printbridge -f"
  else
    echo "  ⚠ systemd non disponibile: avvio in background semplice (no auto-restart)."
    nohup node src/server.js > "$INSTALL_DIR/bridge.log" 2>&1 &
  fi
}

echo ""
echo "  → Installazione servizio persistente..."
if [[ "$OSTYPE" == "darwin"* ]]; then
  install_macos_service
else
  install_linux_service
fi

echo ""
echo "  ╔══════════════════════════════════════════╗"
echo "  ║   ✓ Installazione completata!             ║"
echo "  ╚══════════════════════════════════════════╝"
echo ""
echo "  Stampanti Skip Tap è ora un servizio: parte da solo all'accensione e si"
echo "  riavvia se si blocca. Non serve tenerlo aperto a mano."
echo ""
echo "  Verifica:  curl -s http://localhost:9100/health"
echo "  Configura: dashboard Skip Tap → Stampanti"
echo ""
