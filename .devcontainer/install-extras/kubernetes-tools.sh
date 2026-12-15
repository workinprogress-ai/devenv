#!/usr/bin/env bash
# durable: yes
set -euo pipefail

# Meta-installer for the Kubernetes administration set: k9s, telepresence,
# helm, logcli, terraform. Every tool in this set targets ANY kubeconfig context — a remote
# cluster (staging, prod) or a local one — none of them needs a local
# cluster factory. Pure clients: install this set on a remote-only machine
# and cluster administration works in full.
# (k3d — the local-cluster factory — lives in local-cluster-stack.sh: a
# machine with no local cluster has no use for it.)
# Fail-fast: the first failed component aborts the run. terraform runs last:
# HashiCorp's hosts refuse some regions, so on such a machine every other tool
# is already installed when the run stops there.
EXTRAS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

for script in k9s.sh telepresence.sh helm.sh logcli.sh terraform.sh; do
  echo "==> install-extras: ${script}"
  bash "${EXTRAS_DIR}/${script}"
done

echo ""
echo "Kubernetes administration set installed (k9s, telepresence, helm, logcli, terraform — any context, remote or local):"
k9s version --short 2>/dev/null || k9s version
telepresence version
helm version --short
logcli --version
terraform version | head -1
