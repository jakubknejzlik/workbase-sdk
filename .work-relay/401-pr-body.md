Detail list labels and relation captions of authorized, projected cards (canonical and plugin-contributed) now enter the effective `enumLabels`. Relation captions cover every authorized 1:n relation card and hinted relation, not only `detail.relations` hints.

Verification: typecheck passes locally. The core Vitest run could not start in the author sandbox (`listen EPERM 127.0.0.1`), so core tests are unverified locally and left to CI. The rendered EN/CS 1440/900/390 check was not executed.
