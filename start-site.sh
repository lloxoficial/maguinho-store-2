#!/data/data/com.termux/files/usr/bin/bash
cd "$HOME"
termux-wake-lock 2>/dev/null || true
mkdir -p storage

# 1. Garante que o server2.js está rodando
if ! pgrep -f "node.*server2.js" >/dev/null 2>&1; then
  nohup env SESSION_SECRET="${SESSION_SECRET:-dev-secret-change-me}" GEMINI_API_KEY="${GEMINI_API_KEY:-AQ.Ab8RN6IekdcOx-hmTFEkXzkp86acU6umZ1SNoxGM1WgxlPHfNw}" node server2.js > storage/server2.log 2>&1 < /dev/null &
  sleep 1
fi

# 2. Reinicia o cloudflared apontando para a porta real (3001)
pkill -f "cloudflared.*tunnel" 2>/dev/null || true
sleep 1
nohup cloudflared tunnel --url http://127.0.0.1:3001 > storage/tunnel.log 2>&1 < /dev/null &
sleep 3

echo "=== Teste local na porta 3001 ==="
curl -i -s -m 3 http://127.0.0.1:3001/ | head -n 5 || echo "Falhou na porta 3001"

echo ""
echo "=== Novo link do cloudflared ==="
grep -oE "https://[a-zA-Z0-9.-]+\.trycloudflare\.com" storage/tunnel.log | tail -n 1 || echo "Aguardando link no storage/tunnel.log..."
