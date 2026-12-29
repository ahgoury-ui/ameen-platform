# A data request is late

**Alert:** `AmeenDataRequestsLate`. **Customers notice:** a person who asked for their data, or to have it erased, has no answer in time. The law may set the deadline.

## Look

```
SINCE=24h log '"event":"requests.overdue"'
```

It names the tenant and how many. Who the person is stands only in the console of the tenant, **Data requests**, soonest deadline first.

## Do

1. Tell the person at the tenant who has the role `privacy`. The operator does not answer such a request for them.
2. They carry it out or refuse it with a reason, there. For access, the answer holds the data once.
3. If it cannot be done today, they tell the person who asked, and note it at the request.

## Over

No request in the list is past its deadline.
