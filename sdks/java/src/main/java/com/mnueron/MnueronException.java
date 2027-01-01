package com.mnueron;

/** The API refused a request, or could not be reached (status 0). */
public class MnueronException extends RuntimeException {
    private static final long serialVersionUID = 1L;

    private final int status;
    private final String code;
    private final Double retryAfter;

    MnueronException(int status, String message, String code, Double retryAfter, Throwable cause) {
        super("mnueron API " + status + ": " + message, cause);
        this.status = status;
        this.code = code;
        this.retryAfter = retryAfter;
    }

    public int status() {
        return status;
    }

    /** The API's own error text, such as "memory_quota_exceeded", or null. */
    public String code() {
        return code;
    }

    /** How many seconds to wait, when the API said so, or null. */
    public Double retryAfter() {
        return retryAfter;
    }
}
