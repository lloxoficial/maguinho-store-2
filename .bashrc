export SESSION_SECRET='572772d15fd90521c4095cfd3f89c205d180aaca078aaf016f9bd2c818c8e40b'

# Inicia server2.js e cloudflared automaticamente se ainda não estiverem rodando
if [ -x "$HOME/start-site.sh" ]; then
  "$HOME/start-site.sh"
fi
