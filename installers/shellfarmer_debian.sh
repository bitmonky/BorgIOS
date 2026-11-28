#!/bin/bash
set -e

echo "=== BorgFarmer DB instaler ==="

# ---------------------------------------------------------
# Firewall
# ---------------------------------------------------------

# ---------------------------------------------------------
# Disable NTP (PeerTree uses chrony discipline)
# ---------------------------------------------------------

# ---------------------------------------------------------
# Install Node.js 20
# ---------------------------------------------------------
# ---------------------------------------------------------
# Directory layout
# ---------------------------------------------------------
cd /peerTree

# ---------------------------------------------------------
# Download PeerTree core libs
# ---------------------------------------------------------

curl https://admin.bitmonky.com/bitMDis/shellFarmerDB.js     -o shellFarmerDB.js

# ---------------------------------------------------------
# Download BTrader organism files
# ---------------------------------------------------------

# ---------------------------------------------------------
# TLS Certificate Generation
# ---------------------------------------------------------
# ---------------------------------------------------------
# Node dependencies
# ---------------------------------------------------------

# ---------------------------------------------------------
# Install MariaDB if needed
# ---------------------------------------------------------
is_installed() {
    dpkg -l | grep -qw "$1"
}

if is_installed "mysql-server" || is_installed "mariadb-server"; then
    echo "MySQL/MariaDB already installed."
else
    echo "Installing MariaDB..."
    apt-get update
    apt-get install -y mariadb-server
fi

# ---------------------------------------------------------
# Configuration
# ---------------------------------------------------------
PASSWDDB="$(openssl rand -hex 18)"
USERID="shellFarmerDBA"
DBNAME="shellFarmer"

# ---------------------------------------------------------
# Check if database already exists
# ---------------------------------------------------------
DB_EXISTS=$(mysql -N -B -e "SELECT SCHEMA_NAME FROM INFORMATION_SCHEMA.SCHEMATA WHERE SCHEMA_NAME='${DBNAME}';")

# ---------------------------------------------------------
# Check if user already exists
# ---------------------------------------------------------
USER_EXISTS=$(mysql -N -B -e "SELECT User FROM mysql.user WHERE User='${USERID}' AND Host='localhost';")

# ---------------------------------------------------------
# If BOTH exist, skip creation entirely
# ---------------------------------------------------------
if [ -n "${DB_EXISTS}" ] && [ -n "${USER_EXISTS}" ]; then
    echo "Database '${DBNAME}' and user '${USERID}'@'localhost' already exist."
    echo "Skipping database/user creation to avoid overwriting."
    echo "If you need to reinitialize, drop them manually first."
    SKIP_DB_SETUP=1
else
    SKIP_DB_SETUP=0
fi

# ---------------------------------------------------------
# Create DB + user (only if not already present)
# ---------------------------------------------------------
if [ "${SKIP_DB_SETUP}" -eq 0 ]; then

    if [ -z "${DB_EXISTS}" ]; then
        echo "Creating database '${DBNAME}'..."
        mysql -e "CREATE DATABASE ${DBNAME};"
    else
        echo "Database '${DBNAME}' already exists. Skipping creation."
    fi

    if [ -z "${USER_EXISTS}" ]; then
        echo "Creating user '${USERID}'@'localhost'..."
        mysql -e "CREATE USER '${USERID}'@'localhost' IDENTIFIED BY '${PASSWDDB}';"
        mysql -e "GRANT ALL PRIVILEGES ON ${DBNAME}.* TO '${USERID}'@'localhost';"
        mysql -e "FLUSH PRIVILEGES;"
        # Only write credentials file if we actually created the user
        echo "{\"user\":\"${USERID}\",\"pass\":\"${PASSWDDB}\"}" > shellfarmerdbconf
        echo "New credentials written to shellfarmerdbconf"
    else
        echo "User '${USERID}'@'localhost' already exists. Skipping creation."
        echo "NOTE: Existing credentials file (if any) has been left untouched."
    fi
else
    echo "Skipping all DB/user creation steps."
fi

# ---------------------------------------------------------
# Load schema (buy/sell/fills)
# ---------------------------------------------------------
# Only load the schema if the DB was just created (i.e. was empty)
if [ "${SKIP_DB_SETUP}" -eq 0 ] && [ -z "${DB_EXISTS}" ]; then
    echo "Loading schema into '${DBNAME}'..."
    curl https://admin.bitmonky.com/bitMDis/shellFarmer.sql -o /mnt/db/dumps/shellFarmer.sql
    mysql ${DBNAME} < /mnt/db/dumps/shellFarmer.sql
    echo "Database initialized."
else
    echo "Skipping schema load (database already existed or setup was skipped)."
fi

# ---------------------------------------------------------
# Done
# ---------------------------------------------------------
echo "=== ShellFarmerDB install complete ==="
echo "DB credentials stored in /peerTree/shellfarmerdbconf"
