# 0129 — What an author brings along

Date: 2027-01-01. Work package: WP19, part C. How to use it: the guides [Write a pack](../guides/write-a-pack.md), [Write a connector](../guides/write-a-connector.md) and [Write a channel](../guides/write-a-channel.md).

**Context.** The architecture says that connectors and channels are behind ports of the kernel. An author who wrote one had no way to give it to the server: `startServer` made the built-in ones and no other. So every author would have changed `packages/`.

**Decision.**

1. **A connector is given when the server starts**, as a function (`connectors`), like the signing service and whatever sends invoices. It is handed the guarded way out, a resolver of secrets and a clock, and nothing else of the platform.
2. **A kind that the platform has cannot be given again**, also one that is not offered here (`sqlserver`, `excel`), nor one twice: the start stops. Two people approve a connection by its kind. What they approved as `rest` must not be carried out by something else.
3. **It is not loaded by a name in a setting.** Code that runs with the rights of the server is named in the program that starts it, where it is reviewed, and not in a file of settings.
4. **A channel is not given to the server.** It needs a way in, settings, an approval, a screen and limits, and a small port for all of that would be a guess before a third one exists. The guide shows a channel as a program beside the platform, over the modules that `startServer` returns, and says what it does without.
5. **What holds a connector is a test that is given to authors** (`tools/tests/connector-port.ts`). The built-in `rest` passes it too, so that it asks for nothing the platform does not do itself.
6. **The demo takes its tenants from the packs** (`demoTenants`), so that a new pack is tried without a change to our tools.

**Consequences.** The ready image starts the platform's own program; whoever brings a connector builds an image that starts theirs. What an author may use of `modules` is not frozen: a new version can change it, and then the examples and their tests change with it.
