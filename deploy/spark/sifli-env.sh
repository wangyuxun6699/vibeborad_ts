export SIFLI_SDK="${SIFLI_SDK_PATH:?Set SIFLI_SDK_PATH to the staged SDK}"
export RTT_CC=gcc
export RTT_EXEC_PATH=/opt/sifli-toolchain/bin
export ENV_ROOT=/opt/sifli-python
export PYTHONPATH="$SIFLI_SDK/tools/build:$ENV_ROOT"
export PYTHONDONTWRITEBYTECODE=1
export PATH="$ENV_ROOT/bin:$RTT_EXEC_PATH:$SIFLI_SDK/tools:$PATH"
