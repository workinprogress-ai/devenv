# tool-help-backends

`record-and-exit` is the one stub behind every backend name the `--help` test puts first on `PATH`
(`git`, `gh`, `az`, `kubectl`, ...): the test links it under each name, and a call appends one line
to the file named by `DEVENV_HELP_TEST_RECORD` and exits 0. A tool whose `--help` reaches any of them
fails the test without anything having run.
