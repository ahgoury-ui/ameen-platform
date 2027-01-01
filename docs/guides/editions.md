# Editions: Cloud, Dedicated, Private

For whoever buys, and for whoever installs. It says who does what in each edition, and where that is written down in detail. What was never tried is said where it matters, and once more [at the end](#tried-and-not-tried).

**The code is the same.** There is no switch named "edition", no feature that only one of them has, and no licence key. An edition is an answer to two questions: whose place is it, and who runs it. What is turned on is decided by settings, and every customer can read them.

The platform is designed to support compliance with laws and standards. Whether you meet them depends on how you use it, and on people: see [Evidence](evidence.md).

## Which one

| | Cloud | Dedicated | Private |
|---|---|---|---|
| For | whoever wants no servers | whoever must have a place of their own | banks, government, whoever may send nothing out |
| Runs in | a place of the provider of this platform, one for each region | an account in a cloud, for you alone, in your region | your own data centre |
| Who runs it | the provider | the provider or you, by contract | you |
| Others in the same place | yes, each a tenant | no | no |
| Recipe | [a module for a cloud](clouds.md), or [the chart](deploy.md#a-cluster-kubernetes-and-openshift) | the same | [the chart](deploy.md#a-cluster-kubernetes-and-openshift), or one machine with [Compose](deploy.md#one-machine-with-compose) or [systemd](deploy.md#one-machine-with-systemd-and-caddy) |
| Is there today | **no.** Nothing is hosted | the recipe is there; its modules were never applied to a cloud | the recipe is there and was tried, without a customer |

"The operator" below is whoever runs the servers: the provider in Cloud, whoever the contract names in Dedicated, you in Private.

## Where data lies

| | Cloud | Dedicated | Private |
|---|---|---|---|
| Conversations, documents, receipts, settings | one PostgreSQL in the region, for all tenants | one PostgreSQL, yours alone | your PostgreSQL, or a SQLite file on one machine |
| Kept apart from other tenants | in every query, and once more by the database itself ([Store](store.md#postgresql-roles)) | there are no others, and it is checked all the same | as Dedicated |
| Sealed at rest | each tenant under a key of its own ([Keys](keys.md)) | the same | the same |
| Region | one deployment is in one region. Nothing copies between two | the region you choose | your building |

What leaves the place, in every edition, is this, as far as we know the code:

| What | Where to | How to have none of it |
|---|---|---|
| what a model needs for an answer, with names and numbers hidden as far as they are recognised | the model's provider | a model of your own, below |
| what an action needs | your own systems | connect none |
| documents from web addresses | the pages that are named | off, unless you have [the closed reader](deploy.md#the-reader-of-documents); `"addresses": false` in the [settings](server.md#the-operators-settings) |
| speech, when voice or telephone is on | a speech provider; a server of your own can be one ([Voice](voice.md)) | leave it off, as it is at first |
| messages and calls | the provider of [WhatsApp](whatsapp.md) or of the [telephone](telephone.md) | leave them off. Neither works without that provider |
| figures about the running, without what customers write | a collector of yours ([Telemetry](telemetry.md)) | nothing is sent by default |
| security events | the address a tenant named ([Security events](security-export.md)) | off by default |
| sign-in of customers and staff, and the public keys for it | the identity provider of each tenant, and of the operator ([Identity](identity.md)) | it can be one of your own |
| a customer's sign-in, exchanged for one that holds at your system | the token service that the operator names ([Customer token exchange](identity.md#customer-token-exchange)) | name none, as at first, or one of your own |
| questions for secrets, with the platform's own credential | the store of secrets that the operator names ([Secrets](model-gateway.md#secrets)) | files or variables on the machine, as at first, or a store of your own |
| the mail address of whoever asks for a trial, and the letter | a mail service ([Self-serve trials](trials.md)) | leave trials off, as at first |
| names of hosts | the name server of the machine, also to see that a tenant owns a host name | a name server of your own |

What you add yourself goes where you send it: a [connector](write-a-connector.md) or a [channel](write-a-channel.md) of your own, a [signing service](signing.md#a-signing-service-outside-the-platform), whatever sends [invoices](usage-and-plans.md), a database or backups in another place.

Nothing is sent to the makers of the platform.

## Which models

No edition brings a model. You name providers and models in a file ([Model gateway](model-gateway.md#configuration)).

- **Cloud and Dedicated:** a hosted model, over the provider kinds `openai-compatible`, `azure-openai`, `anthropic` and `google`. You or the operator have the contract with its provider.
- **Private:** a model with open weights on machines of yours, behind a server that speaks as OpenAI does (`openai-compatible`). `credentialRef: "none"` is for one without a key. How many machines it needs was not measured here.
- **Each route says its region.** A tenant that allows only some regions is not served by a route in another: the call is refused (`residency_violation`). The same holds for connections to systems. It is what *you* wrote into the file: the platform cannot see where a provider really works.
- **A new model is examined before it serves**, with questions in English and Arabic and with attacks ([Bringing in a new model](model-gateway.md#bringing-in-a-new-model)).

The `mock` model is for tests and the demo.

## What is turned on

| | At first | Who turns it on |
|---|---|---|
| The assistant on the website | on, when a tenant has a pack and a host | the operator makes the tenant ([Control plane](control-plane.md#set-it-up)) |
| WhatsApp, voice, telephone | off | the tenant, two people; the operator names the provider of speech |
| Reading pictures in documents | off | the operator |
| [Plans, limits, invoices](usage-and-plans.md) | none: usage is counted and nothing is limited | the operator |
| [Self-serve trials](trials.md) | off | the operator, two people. Meant for Cloud; leave it off elsewhere |
| The demonstration (`npm run start:demo`) | does not start in production | nobody |

## Who holds the keys

| | Cloud | Dedicated | Private |
|---|---|---|---|
| The key over all tenants' keys (`WRAPPING_KEY_REF`) | the operator | whoever runs it | you |
| The key that signs ledgers and receipts (`SIGNING_KEY_REF`) | the operator | whoever runs it | you |
| The key that signs packs | whoever makes the release; you can trust one of your own instead ([Packs](packs.md#keys)) | the same | the same |
| Passwords to your own systems | in a store of secrets; the platform holds the place and never the value | the same | the same |

**Whoever runs the servers can read what is on them.** They hold the key over the other keys. Sealing keeps out whoever gets the database or a copy of it, and not the operator. In Cloud you have to trust the operator, by contract and by what the [ledger](trust.md) shows. If you may not, take Private, or Dedicated and run it yourself.

A key in a key service of yours, which you can take away from the operator ("bring your own key"), **is not there yet**: the port exists and no service is connected ([Keys](keys.md#where-the-keys-of-the-tenants-are-and-what-that-means)). The same holds for [signing](signing.md#a-signing-service-outside-the-platform).

## Updates

A release is one image, one chart and a list of what is in them, signed. Everybody can check it before use ([Checking a release](deploy.md#checking-a-release)). **No release has been published yet.**

- **Cloud:** the operator decides when. All tenants get a release at the same moment. A new version of a *pack* waits for each tenant ([Control plane](control-plane.md#move-tenants-to-a-new-version-of-a-pack)).
- **Dedicated and Private:** whoever runs it decides when. In a cluster the old servers serve until the new ones are ready, or both stand side by side ([Blue and green](deploy.md#blue-and-green)). On one machine there is a short pause.
- **The way back** is to the release before, and not further.
- **Without a network:** the image has to be carried in and put into a registry of yours; the chart takes the name of one. The check of a release asks services on the internet, so do it before you carry it. There is no guide for the whole way, and nobody tried it.

## Backup, and how much can be lost

These are what the recipes do, and not a promise. A promise belongs into a contract, after you have practised a restore.

| Recipe | How much is lost at most, when the machine or the database is gone | How long until it serves again |
|---|---|---|
| One machine, Compose | what was written since the last backup. You set when it is made; each night is up to a day and the length of a run ([Backup and restore](deploy.md#backup-and-restore)) | not measured |
| One machine, systemd | the same; a timer makes one each night | not measured |
| A cluster with your own PostgreSQL | the same with the backup of the chart; less, when your database goes back to any moment | not measured |
| A module for a cloud | by the vendors' documents a few minutes: the managed database goes back to any moment of the last days, 14 at first and 7 on Google (`keep_backups`). **Not tried** | not measured. The database alone can take half an hour |

- **Losing one server** of a cluster loses nothing that was answered. A turn that was running is taken up by another.
- **A backup holds no keys.** Without the keys it cannot be read, by you either. Keep them in another place: [the list](deploy.md#backup-and-restore).
- **In a cloud there is no copy outside the account** unless you make one ([Clouds](clouds.md)).
- **An erased customer is still in older backups**, until those are deleted.

Proposals for how well it should run (99.5 % of turns without a failure, 95 % within 12.8 seconds) and the alerts for them are in [Observability](observability.md#objectives). They are measured by you. Nobody promises them here.

## What you must do, whatever edition it is

These stay with the **customer**. No edition takes them over.

1. **Say what the assistant may do.** Connect your systems, and have a second person approve ([Connect your own system](connect-systems.md)). Look whether each system checks that what is asked for belongs to the customer who asks.
2. **Look at every text** that customers read: the notice, the consents, the answers of the pack.
3. **Have people** who take over what the assistant hands on ([Answering customers](control-plane.md#answering-customers)). Without them it only says how to reach you.
4. **Name two people** for every change, and take away the access of whoever leaves. They sign in through your identity provider.
5. **Answer requests about personal data** in time. The platform collects and erases what it holds ([Trust](trust.md)); what your own systems hold is yours.
6. **Decide how long things are kept**, and check with a lawyer what the law of your country asks.

And these with the **operator**, which in Private is you:

1. Keep the keys apart from the backups, and a copy of both in another place.
2. Practise a restore before the first customer, and again each time the recipe changes.
3. Bring updates in, and read what each one says.
4. Watch the alerts. The [runbooks](../runbooks/README.md) say what to do for each.
5. Keep the time of the machines right, and the certificates valid.
6. Tell each tenant who else handles its data: the cloud, the provider of the model, of speech, of messages.

Support hours, an incident process and a data-processing agreement are papers between you and the provider of the platform. They are not in this repository.

## When you leave

A tenant takes along everything that the platform keeps of it, as one signed file that can be checked without the platform ([Everything of a tenant](evidence.md#everything-of-a-tenant)). Its configuration is a second file, without passwords ([Export, import, roll back](control-plane.md#export-import-roll-back)). Conversations cannot be read back in. Then the tenant is erased, by two people ([The end of a tenant](keys.md#the-end-of-a-tenant)).

**From one edition to another** there is no ready way. The file with the configuration is signed by the deployment it came from, and another one refuses it while it does not know that key. Nobody has tried such a move. Plan to set the tenant up anew, with the file beside you, and keep the old conversations in the archive.

## Tried and not tried

| | |
|---|---|
| **Tried**, by a program that can be run again | Compose and systemd on one machine, with a backup and a restore ([Trying the recipes](deploy.md#trying-the-recipes)); the chart on a cluster made for it, with two releases |
| **Tried once** | one hosted model, with all questions and attacks of the packs, in English and Arabic, on made-up data |
| **Tried by a rehearsal** | making, signing and checking a release |
| **Never tried** | any module on a real cloud; OpenShift; a place without a network; a model with open weights; a real speech provider, WhatsApp or a telephone line; several regions; a real customer |
| **Not there** | a hosted Cloud edition; a key service of the customer; measured times of a restore; a penetration test by somebody independent ([how to prepare one](penetration-test.md)) |

Before you sign for an edition, have the steps that matter to you done once in your own place: install, connect one system, lose the database, restore, leave.
