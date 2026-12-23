/**
 * JOSE verification fixtures. `rs` and `es` are RFC 7515 appendices A.2 and A.3; `ed` is RFC 8037
 * appendix A.4. The rest were generated once with throwaway keys whose private halves were discarded.
 */
export const JOSE = {
  "rs": {
    "jwk": {
      "kty": "RSA",
      "n": "ofgWCuLjybRlzo0tZWJjNiuSfb4p4fAkd_wWJcyQoTbji9k0l8W26mPddxHmfHQp-Vaw-4qPCJrcS2mJPMEzP1Pt0Bm4d4QlL-yRT-SFd2lZS-pCgNMsD1W_YpRPEwOWvG6b32690r2jZ47soMZo9wGzjb_7OMg0LOL-bSf63kpaSHSXndS5z5rexMdbBYUsLA9e-KXBdQOS-UTo7WTBEMa2R2CapHg665xsmtdVMTBQY4uDZlxvb3qCo5ZwKh9kG4LT6_I5IhlJH7aGhyxXFvUK-DWNmoudF8NAco9_h9iaGNj8q2ethFkMLs91kzk2PAcDTW9gb54h4FRWyuXpoQ",
      "e": "AQAB"
    },
    "input": "eyJhbGciOiJSUzI1NiJ9.eyJpc3MiOiJqb2UiLA0KICJleHAiOjEzMDA4MTkzODAsDQogImh0dHA6Ly9leGFtcGxlLmNvbS9pc19yb290Ijp0cnVlfQ",
    "signature": "cC4hiUPoj9Eetdgtv3hF80EGrhuB__dzERat0XF9g2VtQgr9PJbu3XOiZj5RZmh7AAuHIm4Bh-0Qc_lF5YKt_O8W2Fp5jujGbds9uJdbF9CUAr7t1dnZcAcQjbKBYNX4BAynRFdiuB--f_nZLgrnbyTyWzO75vRK5h6xBArLIARNPvkSjtQBMHlb1L07Qe7K0GarZRmB_eSN9383LcOLn6_dO--xi12jzDwusC-eOkHWEsqtFZESc6BfI7noOPqvhJ1phCnvWh6IeYI2w9QOYEUipUTI8np6LbgGY9Fs98rqVt5AXLIhWkWywlVmtVrBp0igcN_IoypGlUPQGe77Rw"
  },
  "es": {
    "jwk": {
      "kty": "EC",
      "crv": "P-256",
      "x": "f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU",
      "y": "x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0"
    },
    "input": "eyJhbGciOiJFUzI1NiJ9.eyJpc3MiOiJqb2UiLA0KICJleHAiOjEzMDA4MTkzODAsDQogImh0dHA6Ly9leGFtcGxlLmNvbS9pc19yb290Ijp0cnVlfQ",
    "signature": "DtEhU3ljbEg8L38VWAfUAqOyKAM6-Xx-F4GawxaepmXFCgfTjDxw5djxLa8ISlSApmWQxfKTUJqPP3-Kg6NU1Q"
  },
  "ed": {
    "jwk": {
      "kty": "OKP",
      "crv": "Ed25519",
      "x": "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo"
    },
    "input": "eyJhbGciOiJFZERTQSJ9.RXhhbXBsZSBvZiBFZDI1NTE5IHNpZ25pbmc",
    "signature": "hgyY0il_MGCjP0JzlnLWG1PPOt7-09PGcvMg3AIbQR6dWbhijcNR4ki4iylGjg5BhVsPt9g7sVvpAr_MuM0KAg"
  },
  "ps": {
    "jwk": {
      "kty": "RSA",
      "n": "qljaFLVThwU8VoIlwKjXpnSkuu2egUS-6Ahc5X1q1b9sVPVSbkOqOebIl9gJZ_tglhzGtm0iydlE85HbwsKgyHpvcgX4hdZHhIhx5PA3q02HclwIUhSYRHa4IFp3ksNcNyUrs4dvIpmmax6fSdatBXPP5bUViu-MSay2asPStpwoRPcwdvbKi-LWyzavgdPwY6CGbwYGKgwCWYKjeNxOZga6LttHe0WOZtQIWxUOgBMvfz7fIQTjyu0LjF3Re-kmniF05-jvVVEfE2lXgQL-k2nUIkem-Ce3Tx43gINxNLpzIHE9QdLt0HmEwZBfbU3obediu8MoFhOb3R-Zc30YuQ",
      "e": "AQAB",
      "kid": "fixture-ps"
    },
    "input": "eyJhbGciOiJQUzI1NiIsImtpZCI6ImZpeHR1cmUtcHMifQ.eyJpc3MiOiJodHRwczovL2lzc3Vlci5leGFtcGxlIn0",
    "signature": "BHKDKRY3tbXDREc6wvifTqNl5T9I2gyuL3y5lJKQiKp3kE2gVHqf11Y4cxySvIepPug1CmNH3jt6T8pWLXx6QZTGRQPte-xGuMmJpoqDqNOPNGYg8BgFDOWi16bWNCHzDrO5rmXoSLMq3RroRlDV6pKAyGdMlkVHhUhGskVQAj7EWIpJvtVl1Bx9ra3wigRhmDnza0i3VbUfehRIZs_mMWVanYZjhyxAUhSJrrN4q_IeJTFWae9qhtxGnjxZWGmlcSWzvjoQk8k6s4_GGE3oR1J-tdy-stlHVxTCTnYcehCJ7LzvGFdt3OfYivwDckDYGtW50OJqeM-uRN2vCyNcrg"
  },
  "psLongSaltSignature": "gOAaRoM86gvgjr_RG9e6wu-p1XyubOdjPB0B92SxnaMloavqTziVAmYyQ-4qRq6zNMJOGtam-qUXBX3Q7o5UOVNtVUyhJKe5PlLin-2mqml_xJFXrNjxh58AZ9wqfedSd97vj0-hAv0lqbtJOe_MM9PX7lQOdSNyxKwQbpmLkjf-j74xDOZ-nSBaVZQAhsd2lgy5fTHQ8cPFNoIE5r53WyxfSDW89Lsniih4n2DauuSTDbuswwO5SJzOco2UdvmylAlBfc5FTyPV3p2ElYe8D_bJIEHIB2poKIJaQDdsz9ei0Z6ipZiqqFolvr8pN33yFx6TmY-jH1lGXl4ehMCpUQ",
  "rsSignatureByPsKey": "erHAcZeA5EdcWGLIJh8gA4riC__fKibje3K8KKNcIxRVpAQj1cetCALQsdBw7jLlMHsJ64nvVO5SAbujTRZKgrD7YEJlbolxPWmHKT5Z8ZNgT1y7o89uZ46ncST3b0qnBlzQWpVyBhNNIweKsAQuG-GVTDn7qRWDtVSet9vsbumjyIv1b8R3T9fMVpU-rDEr9sr6vLhjvvOVg0wgP3purTpthrn3RUxZXrYIh8pt0ZMruje6Ah35XyHowxpX5AloMEHD9trlt1svsqWcwOpvoWSyImUzC198714fj4SiVVYPsBzyP79c6laIKgAzNc79xRV4UXF5O0yHzzfNTcWgEQ",
  "weakRsaJwk": {
    "kty": "RSA",
    "n": "mnYJ9SQ917Na_puhFFbi8-9LXrHl2zoO8ZI4cIiv-TIO2SEwJnV-sI6ktn0_ImwrC31kxtB5yQe9gigGjafuTe-A5doHdZQ-0TigHo8LOQcY2y_HjWgiBDkKVW95cymaqfRnrCNd2DVqKSEdtM98-yaDa1G1LAoxDi-G2fRywXM",
    "e": "AQAB"
  },
  "p384Jwk": {
    "kty": "EC",
    "x": "sQjES_U-E15jVh65kNqH65F0XHHUuq2qdtK6wD_PVrwDLuXPV26LdJkqzjT6eNWK",
    "y": "y8liBgHwctY0vMIoU1bV3mT077ZzZOMnE56keEep5pgg0Mzi_ZldD0ZKnnEIp7Xr",
    "crv": "P-384"
  },
  "esDer": {
    "jwk": {
      "kty": "EC",
      "x": "I9jGKy7xTHfnIIgwbPYQBGZOAO-cQAHv7MS5BOmL_No",
      "y": "js8cX1z2DdSWu8UEtcI0iwp6LBL5XNcofUZyoMe7BzU",
      "crv": "P-256"
    },
    "signatureDer": "MEQCIGV70uZ4eFFujy5WY2mBmspd9oOFZS6LD_dzF1v0esaYAiAWRgQ3rfo2HdLSqI3Xzug3uuxlXpmDaqUfMjsAx0bzBw"
  },
  "generatedInput": "eyJhbGciOiJQUzI1NiIsImtpZCI6ImZpeHR1cmUtcHMifQ.eyJpc3MiOiJodHRwczovL2lzc3Vlci5leGFtcGxlIn0",
  "weakRsaSpki": "MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQCadgn1JD3Xs1r-m6EUVuLz70teseXbOg7xkjhwiK_5Mg7ZITAmdX6wjqS2fT8ibCsLfWTG0HnJB72CKAaNp-5N74Dl2gd1lD7ROKAejws5BxjbL8eNaCIEOQpVb3lzKZqp9GesI13YNWopIR20z3z7JoNrUbUsCjEOL4bZ9HLBcwIDAQAB",
  "p384Spki": "MHYwEAYHKoZIzj0CAQYFK4EEACIDYgAEsQjES_U-E15jVh65kNqH65F0XHHUuq2qdtK6wD_PVrwDLuXPV26LdJkqzjT6eNWKy8liBgHwctY0vMIoU1bV3mT077ZzZOMnE56keEep5pgg0Mzi_ZldD0ZKnnEIp7Xr"
} as const;
