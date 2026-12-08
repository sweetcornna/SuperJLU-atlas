package io.github.sweetcornna.superjlu;

final class HostFailure extends Exception {
    final String code;

    HostFailure(String code, String message) {
        super(message);
        this.code = code;
    }
}
