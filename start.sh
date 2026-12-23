#!/bin/sh
# Run ./start.sh to start Quant View.
cd "$(dirname "$0")" && node server.js --open
