FROM node:24-alpine AS ui
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN node --experimental-strip-types --test tests/images.mjs && npm run build

FROM golang:1.26-alpine AS server
WORKDIR /src
COPY go.mod *.go ./
COPY --from=ui /src/dist/client dist/client
RUN go test ./... && CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /paperdrop .

FROM scratch
COPY --from=server /paperdrop /paperdrop
USER 65532:65532
EXPOSE 8080
ENTRYPOINT ["/paperdrop"]
