#!/bin/sh
set -eu

. /app/deploy/spark/sifli-env.sh
cd "$(dirname "$0")/../project"
exec scons --board=sf32lb52-lchspi-ulp -j4
