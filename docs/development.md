# Working on the port

Follow the [build instructions](../README.md#build) first. Run `make test check` from the repo root. The desktop tests use a local server with fake data. They also exercise workspace features, even when the PS5 build has them turned off.

Run `make check-signin-fixture` with Bun installed to check session renewal against T3’s own code.

## Updating dependencies

- **T3 mobile** — [upstream.rev](../upstream.rev) selects the T3 commit. To try another revision, update that file and set `T3_SOURCE` to a fresh absolute path before running `./setup.sh`. The script also installs the locked mobile dependencies.
- **FruitBasket** — Set `FRUITBASKET_PIN` in the [workflow](../.github/workflows/port.yml) to a published SDK tag. Use a fresh build directory when switching SDKs. A release tag fails if its SDK predates the latest stable release.

[CI](https://github.com/hadobedo/T3Code-FruitBasket/actions/workflows/port.yml) checks the pinned T3 revision and upstream main separately. Only the pinned combination uploads an installer. Monday builds also check compatibility with the latest stable FruitBasket release. For a manual run, choose **latest** or **pinned**.

## Reporting a crash

If you see **This screen stopped working**, copy the short line above **Try again**. It names the component and screen, for example `TypeError in Chat / chat`. You can also find it by searching for `t3 recover:` in `/data/fruitbasket/apps/t3reader/t3reader.log`. Share just that line and what you pressed.
