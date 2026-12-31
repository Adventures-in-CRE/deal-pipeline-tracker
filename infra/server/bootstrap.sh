#!/usr/bin/env bash
# Hardens a fresh Ubuntu 24.04 droplet and installs Docker. Runs as root, safe to re-run.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a
cloud-init status --wait >/dev/null 2>&1 || true
APT='apt-get -y -q -o DPkg::Lock::Timeout=300 -o Dpkg::Options::=--force-confold'

# Key-only SSH. The listening port is left alone.
cat > /etc/ssh/sshd_config.d/00-deal-pipeline.conf <<'CONF'
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin prohibit-password
X11Forwarding no
AllowAgentForwarding no
MaxAuthTries 3
LoginGraceTime 30
CONF
sshd -t
systemctl reload ssh 2>/dev/null || systemctl restart ssh.socket

$APT update
$APT upgrade
$APT install ca-certificates curl ufw fail2ban unattended-upgrades jq
install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu noble stable" > /etc/apt/sources.list.d/docker.list
$APT update
$APT install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin

# Second firewall layer behind the DigitalOcean one.
ufw default deny incoming >/dev/null
ufw default allow outgoing >/dev/null
ufw allow 22/tcp >/dev/null
ufw --force enable >/dev/null

cat > /etc/fail2ban/jail.d/sshd.local <<'CONF'
[sshd]
enabled = true
backend = systemd
maxretry = 5
findtime = 10m
bantime = 1h
bantime.increment = true
bantime.maxtime = 1w
CONF
systemctl enable --now fail2ban >/dev/null 2>&1; systemctl restart fail2ban

# Security updates install daily; reboots, when needed, happen overnight New York time.
cat > /etc/apt/apt.conf.d/20auto-upgrades <<'CONF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
CONF
cat > /etc/apt/apt.conf.d/52deal-pipeline <<'CONF'
Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-Time "08:30";
Unattended-Upgrade::Remove-Unused-Dependencies "true";
CONF
systemctl enable --now unattended-upgrades >/dev/null 2>&1

# Containers cannot gain privileges, and logs cannot fill the disk.
cat > /etc/docker/daemon.json <<'CONF'
{"log-driver":"json-file","log-opts":{"max-size":"10m","max-file":"3"},"live-restore":true,"no-new-privileges":true}
CONF
systemctl enable docker >/dev/null 2>&1; systemctl restart docker

# Image builds need more than 2 GB for short periods.
if [ ! -f /swapfile ]; then fallocate -l 2G /swapfile; chmod 600 /swapfile; mkswap /swapfile >/dev/null; echo '/swapfile none swap sw 0 0' >> /etc/fstab; fi
swapon -a; echo 'vm.swappiness=10' > /etc/sysctl.d/60-deal-pipeline.conf; sysctl -q --system

install -d -m 0700 /etc/deal-pipeline /var/backups/deal-pipeline
install -d -m 0755 /opt/deal-pipeline /opt/deal-pipeline/releases
echo BOOTSTRAP_OK
