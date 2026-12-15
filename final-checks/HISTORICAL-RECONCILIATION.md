> Author's own validation, not an independent audit.

# Historical Financial Reconciliation (`v1.1.0` Evidence, Verified by `v1.1.12`)

| Metric | Exact Wei | PROS |
| :--- | ---: | ---: |
| Total actual gas expenditure | `189463000000000` | `0.000189463` |
| Confirmed sponsor-paid expenditure | `102765000000000` | `0.000102765` |
| Confirmed sender-paid expenditure | `86698000000000` | `0.000086698` |
| Unresolved expenditure (`unresolvedFeeWei`) | `0` | `0` |
| Attribution complete (`attributionComplete`) | `true` | — |
| Total policy quota consumed | `990000000000000` | `0.000990000` |
| B2 observed reservation | `330000000000000` | `0.000330000` |
| B2 actual gas expenditure | `34233000000000` | `0.000034233` |
| B2 observed reservation / actual gas ratio | `9.6398×` (~`9.64×`) | — |
| Whole-window shared vault movement | `205497000000000` | `0.000205497` |
| Unexplained shared-vault residual | `102732000000000` | `0.000102732` (`UNEXPLAINED`) |

Accounting identity: `102765000000000 + 86698000000000 + 0 === 189463000000000` wei.
