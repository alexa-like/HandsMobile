import JSZip from 'jszip';

const DOCKER_COMPOSE = `name: openhands-operator
services:
  openhands:
    image: docker.all-hands.dev/all-hands-ai/openhands:latest
    container_name: openhands-server
    restart: unless-stopped
    ports:
      - "\${PORT:-3000}:3000"
    env_file:
      - .env
    environment:
      - SANDBOX_RUNTIME_CONTAINER_IMAGE=\${SANDBOX_RUNTIME_CONTAINER_IMAGE:-ghcr.io/all-hands-ai/runtime:0.35-nikolaik}
      - SANDBOX_USER_ID=\${SANDBOX_USER_ID:-1000}
      - WORKSPACE_MOUNT_PATH=\${WORKSPACE_DIR:-./workspace}
      - LLM_MODEL=\${LLM_MODEL}
      - LOG_ALL_EVENTS=true
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock
      - ./workspace:/opt/workspace_base
      - openhands_state:/.openhands
    extra_hosts:
      - "host.docker.internal:host-gateway"

volumes:
  openhands_state:
`;

const ENV_EXAMPLE = `# Free OpenHands Self-Hosted Operator (no OpenHands API key required)
# Copy this file to .env and pick ANY AI provider supported by LiteLLM.

# Example Cloudflare Workers AI models (set LLM_BASE_URL to your Cloudflare /ai/v1 endpoint):
#   openai/@cf/zai-org/glm-4.7-flash          (primary agentic coding model)
#   openai/@cf/ibm-granite/granite-4.0-h-micro (fallback tool-calling model)
# Other LiteLLM providers:
#   anthropic/claude-sonnet-4-20250514
#   openai/gpt-4.1
#   deepseek/deepseek-chat
#   openrouter/anthropic/claude-sonnet-4
#   ollama/qwen2.5-coder:32b      (100% free local model)
LLM_MODEL=openai/@cf/zai-org/glm-4.7-flash
LLM_API_KEY=YOUR_CLOUDFLARE_API_TOKEN
# LLM_BASE_URL=https://api.cloudflare.com/client/v4/accounts/YOUR_ACCOUNT_ID/ai/v1

# Optional: if using Ollama locally, uncomment:
# LLM_BASE_URL=http://host.docker.internal:11434

# Optional: set an access token if exposing your server over the internet
# OPENHANDS_API_KEY=CHANGE_ME_TO_A_STRONG_TOKEN

SANDBOX_RUNTIME_CONTAINER_IMAGE=ghcr.io/all-hands-ai/runtime:0.35-nikolaik
SANDBOX_USER_ID=1000
WORKSPACE_DIR=./workspace
PORT=3000
`;

const README = `# Free Self-Hosted OpenHands Operator

Run OpenHands on your laptop or VPS with **zero operator API key**.

## Start in 2 commands

\`\`\`bash
cp .env.example .env
# Edit .env with your AI provider key (or Ollama local model)
docker compose up -d
\`\`\`

OpenHands starts at \`http://localhost:3000\`.

## Connect it to HandsMobile

Because HandsMobile runs in a hosted web workspace, expose your local OpenHands port over HTTPS using a tunnel or deploy it to a VPS / Cloud Run / Fly.io:

\`\`\`bash
# Example quick Cloudflare Tunnel (free, no account needed)
cloudflared tunnel --url http://localhost:3000
\`\`\`

Copy the \`https://*.trycloudflare.com\` URL that prints out, click **OpenHands** in the top bar of HandsMobile, paste the URL, and click **Connect**.

You immediately get full Linux terminal (\`npm\`, \`pip\`, \`git\`), file read/write/edit/delete, real headless browser automation, and web tools powered by OpenHands!
`;

export async function downloadOpenHandsDockerKit(): Promise<void> {
  const zip = new JSZip();
  zip.file('openhands-setup/docker-compose.yml', DOCKER_COMPOSE);
  zip.file('openhands-setup/.env.example', ENV_EXAMPLE);
  zip.file('openhands-setup/README.md', README);

  const blob = await zip.generateAsync({ type: 'blob' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'openhands-server-setup.zip';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
