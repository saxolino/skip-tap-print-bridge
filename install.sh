#!/bin/bash
# Skip Tap Print Bridge — Installer per macOS/Linux
# Esegui con: curl -fsSL https://raw.githubusercontent.com/saxolino/skip-tap-print-bridge/main/install.sh | bash

set -e

INSTALL_DIR="$HOME/skip-tap-print-bridge"
REPO_URL="https://github.com/saxolino/skip-tap-print-bridge.git"

echo ""
echo "  ╔══════════════════════════════════════════╗"
echo "  ║   Skip Tap Print Bridge — Installer       ║"
echo "  ╚══════════════════════════════════════════╝"
echo ""

# Check Node.js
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

NODE_VERSION=$(node -v)
echo "  ✓ Node.js $NODE_VERSION trovato"

# Clone or update
if [ -d "$INSTALL_DIR" ]; then
  echo "  ✓ Directory esistente, aggiornamento..."
  cd "$INSTALL_DIR"
  git pull origin main 2>/dev/null || true
else
  echo "  → Download in corso..."
  git clone "$REPO_URL" "$INSTALL_DIR"
  cd "$INSTALL_DIR"
fi

# Install deps
echo "  → Installazione dipendenze..."
npm install --production --silent

# Create default config if not exists
if [ ! -f "config.json" ]; then
  cat > config.json << 'CONF'
{
  "port": 9100,
  "printers": []
}
CONF
  echo "  ✓ config.json creato (vuoto — le stampanti verranno configurate dalla dashboard)"
fi

# Create launch script
LAUNCH_SCRIPT="$INSTALL_DIR/start.sh"
cat > "$LAUNCH_SCRIPT" << 'LAUNCH'
#!/bin/bash
cd "$(dirname "$0")"
node src/server.js
LAUNCH
chmod +x "$LAUNCH_SCRIPT"

echo ""
echo "  ╔══════════════════════════════════════════╗"
echo "  ║   ✓ Installazione completata!             ║"
echo "  ╚══════════════════════════════════════════╝"
echo ""
echo "  Per avviare: $INSTALL_DIR/start.sh"
echo "  Per configurare: apri la dashboard Skip Tap → Stampanti"
echo ""

# Auto-start
echo "  → Avvio Print Bridge..."
node src/server.js &
echo ""
echo "  Print Bridge in esecuzione! Torna sulla dashboard."
echo ""
