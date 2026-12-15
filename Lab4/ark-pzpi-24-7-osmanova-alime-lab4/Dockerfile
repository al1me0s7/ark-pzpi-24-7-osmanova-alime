FROM alpine:3.20

RUN apk add --no-cache g++ musl-dev

WORKDIR /app

COPY include ./include
COPY tests ./tests

RUN g++ -std=c++17 -Wall -Wextra -Werror -pthread -Iinclude tests/iot_tests.cpp -o /app/iot_tests

CMD ["/app/iot_tests"]
