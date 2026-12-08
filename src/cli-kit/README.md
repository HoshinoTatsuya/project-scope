# cli-kit

The conventions shared by the command-line tools of this package family (exit codes, connection from the
environment, secret scrubbing, error text, connect retries, atomic report files, argument reading). The
folder is copied verbatim between the packages that ship such a tool, and a CI job compares the copies
(`scripts/check-cli-kit-copy.sh`): change it in one place, copy it, keep it identical.

Rules for the code here: only `node:` built-ins, no import from outside this folder, one declaration per
file, English only.
