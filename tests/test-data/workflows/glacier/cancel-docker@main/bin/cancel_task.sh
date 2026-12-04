#!/bin/sh
# Deliberately ignores TERM/INT so cancellation must be verified and cleaned up.
trap '' TERM INT
echo "cancel-docker task started pid=$$"
sleep 600
echo "cancel-docker task finished"
